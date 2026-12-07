// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { RealtimeVoiceCatalog } from "@mains/contracts/realtime";
import { toast } from "@/components/ui";
import type { AccountInfo } from "@/lib/redux/api/providersApi";
import type { CodexAdapterConfig } from "../../../../shared/adapter.types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  updateConfig: vi.fn(),
  setMemorySetting: vi.fn(),
  resetMemories: vi.fn(),
  selectVoice: vi.fn(),
  webSearchMode: undefined as CodexAdapterConfig["webSearchMode"],
  accountInfo: undefined as AccountInfo | undefined,
  voiceCatalog: vi.fn(() => ({ data: undefined as RealtimeVoiceCatalog | undefined })),
  voiceSettings: vi.fn((_props: { catalog?: RealtimeVoiceCatalog | null; onSelectVoice(voice: string): Promise<boolean> }) => null),
  permissionCatalog: { profilesSupported: true, profiles: [] as Array<{ id: string; description: string | null; allowed: boolean }>, allowedSandboxModes: null as string[] | null, allowedApprovalPolicies: null as string[] | null, requiresNamedProfile: false },
  memorySettings: {
    supported: true,
    memoriesEnabled: true,
    allowToolAssistedChats: true as boolean | null,
  },
}));

vi.mock("@/lib/transport", () => ({
  appEvents: { providers: { onRateLimitsUpdated: () => () => {} } },
}));
vi.mock("@/lib/redux/hooks", () => ({ useAppDispatch: () => vi.fn() }));
vi.mock("@/lib/redux/api", () => ({
  useGetProviderRateLimitsQuery: () => ({ data: undefined, isLoading: false }),
  useGetProviderAccountInfoQuery: () => ({ data: mocks.accountInfo, isLoading: false }),
  useGetProviderRealtimeVoicesQuery: mocks.voiceCatalog,
  useSelectProviderRealtimeVoiceMutation: () => [mocks.selectVoice, { isLoading: false }],
  useConsumeProviderRateLimitResetCreditMutation: () => [vi.fn(), { isLoading: false }],
  useGetCodexPermissionsQuery: () => ({ currentData: mocks.permissionCatalog, refetch: vi.fn() }),
  useListWorkspacesQuery: () => ({ currentData: [] }),
  useListCodexHooksQuery: () => ({ currentData: { supported: true, hooks: [], notices: [] }, refetch: vi.fn() }),
  useSetCodexHookEnabledMutation: () => [vi.fn(), { isLoading: false }],
  useGetCodexMemorySettingsQuery: () => ({ data: mocks.memorySettings, isLoading: false, isFetching: false, error: null }),
  useSetCodexMemorySettingMutation: () => [mocks.setMemorySetting, { isLoading: false }],
  useResetCodexMemoriesMutation: () => [mocks.resetMemories, { isLoading: false }],
}));
vi.mock("./provider-settings-shared", () => ({
  useProviderSettings: () => ({
    provider: { id: "codex", isEnabled: true },
    isLoading: false,
    error: null,
    config: { sandboxMode: "workspace-write", webSearchMode: mocks.webSearchMode },
    updateConfig: mocks.updateConfig,
    updating: false,
  }),
  ProviderSettingsLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ProviderAccountSection: ({ signedIn }: { signedIn: { title: string; description: string; plan: string } | null }) =>
    signedIn ? <div>{signedIn.title}<span>{signedIn.description}</span><span>{signedIn.plan}</span></div> : null,
  ProviderCliSection: () => null,
  ProviderUsageSection: () => null,
  selectedSchemaLabel: () => "None",
}));
vi.mock("./structured-outputs-modal", () => ({ StructuredOutputsModal: () => null }));
vi.mock("./codex-voice-settings", () => ({ CodexVoiceSettings: mocks.voiceSettings }));
vi.mock("./home-card-settings", () => ({ HomeCardSettings: () => null }));

import CodexSettings from "./codex";

beforeEach(() => {
  mocks.updateConfig.mockReset().mockResolvedValue(true);
  mocks.webSearchMode = undefined;
  mocks.permissionCatalog = { profilesSupported: true, profiles: [], allowedSandboxModes: null, allowedApprovalPolicies: null, requiresNamedProfile: false };
  mocks.accountInfo = undefined;
  mocks.voiceCatalog.mockReset().mockReturnValue({ data: undefined });
  mocks.voiceSettings.mockClear();
  mocks.setMemorySetting.mockReset().mockReturnValue({ unwrap: async () => undefined });
  mocks.resetMemories.mockReset().mockReturnValue({ unwrap: async () => undefined });
  mocks.selectVoice.mockReset().mockReturnValue({ unwrap: async () => undefined });
  mocks.memorySettings.supported = true;
  mocks.memorySettings.memoriesEnabled = true;
  mocks.memorySettings.allowToolAssistedChats = true;
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe("Codex account settings", () => {
  it("offers allowed profiles and persists their native id rather than a sandbox value", async () => {
    mocks.permissionCatalog.requiresNamedProfile = true;
    mocks.permissionCatalog.profiles = [
      { id: "project-edit", description: "Project files only", allowed: true },
      { id: "forbidden-profile", description: "Blocked by policy", allowed: false },
    ];
    render(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Codex permissions" }));
    fireEvent.click(await screen.findByRole("option", { name: /project-edit/ }));
    expect(screen.queryByRole("option", { name: /forbidden-profile/ })).toBeNull();
    expect(mocks.updateConfig).toHaveBeenCalledWith({ permissionProfile: "project-edit" });
  });

  it("shows a Google Cloud account as connected", () => {
    mocks.accountInfo = { account: { type: "gcp" }, requiresOpenaiAuth: false };
    render(<CodexSettings />);
    expect(screen.getByText("Google Cloud")).toBeTruthy();
    expect(screen.getByText("Google Cloud credentials")).toBeTruthy();
  });

  it("shows the selected ChatGPT workspace when app-server reports it", () => {
    mocks.accountInfo = {
      account: { type: "chatgpt", email: "codex@example.com", planType: "pro", workspaceName: "Mains team" },
      requiresOpenaiAuth: false,
    };
    render(<CodexSettings />);
    expect(screen.getByText("Mains team")).toBeTruthy();
    expect(screen.getByText("Pro")).toBeTruthy();
  });
});

describe("Codex voice settings", () => {
  it("refreshes the native catalog when settings open and passes new voices to the picker", () => {
    const catalog = { voices: ["cove", "aube", "rio", "viola"], defaultVoice: "cove" };
    mocks.voiceCatalog.mockReturnValue({ data: catalog });
    render(<CodexSettings />);

    expect(mocks.voiceCatalog).toHaveBeenCalledWith("codex", {
      skip: false,
      refetchOnMountOrArgChange: true,
    });
    expect(mocks.voiceSettings.mock.calls.at(-1)?.[0].catalog).toBe(catalog);
  });

  it("uses the explicit voice command rather than saving the provider config", async () => {
    render(<CodexSettings />);
    const picker = mocks.voiceSettings.mock.calls.at(-1)![0];
    await expect(picker.onSelectVoice("maple")).resolves.toBe(true);
    expect(mocks.selectVoice).toHaveBeenCalledExactlyOnceWith({ id: "codex", voice: "maple" });
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });
});

describe("Codex memory settings", () => {
  it("writes the UI-facing tool-assisted value and asks before deleting memories", async () => {
    render(<CodexSettings />);

    fireEvent.click(screen.getByRole("switch", { name: "Include chats that use tools" }));
    expect(mocks.setMemorySetting).toHaveBeenCalledWith({
      providerId: "codex",
      setting: "allowToolAssistedChats",
      enabled: false,
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(mocks.resetMemories).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(mocks.resetMemories).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: /Clear memories/ }));
    await waitFor(() => expect(mocks.resetMemories).toHaveBeenCalledWith("codex"));
  });

  it("shows an unset App Server value without assuming a default", () => {
    mocks.memorySettings.allowToolAssistedChats = null;
    render(<CodexSettings />);
    expect(screen.getByText("Using Codex default")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(mocks.setMemorySetting).toHaveBeenCalledWith({
      providerId: "codex",
      setting: "allowToolAssistedChats",
      enabled: false,
    });
  });
});

describe("Codex Web Search settings", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])("shows success only when the preference saves (%s)", async (saved) => {
    mocks.webSearchMode = "cached";
    const success = vi.spyOn(toast, "success").mockReturnValue("");
    let finishSave!: (value: boolean) => void;
    const saving = new Promise<boolean>((resolve) => { finishSave = resolve; });
    mocks.updateConfig.mockReturnValueOnce(saving);
    render(<CodexSettings />);

    const toggle = screen.getByRole("switch", { name: "Allow web search" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({ webSearchMode: "disabled" });
    expect(success).not.toHaveBeenCalled();

    await act(async () => { finishSave(saved); });
    expect(success).toHaveBeenCalledTimes(saved ? 1 : 0);
  });
});

describe("Codex sandbox settings", () => {
  it("only saves Full Access after confirmation", () => {
    render(<CodexSettings />);
    const chooseFullAccess = () => {
      fireEvent.click(screen.getByRole("button", { name: "Codex permissions" }));
      fireEvent.click(screen.getByRole("option", { name: /Full Access/ }));
    };

    chooseFullAccess();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.updateConfig).not.toHaveBeenCalled();

    chooseFullAccess();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({
      sandboxMode: "danger-full-access",
      permissionProfile: "",
    });
  });
});
