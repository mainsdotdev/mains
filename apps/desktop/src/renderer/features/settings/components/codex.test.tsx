// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { RealtimeVoiceCatalog } from "@mains/contracts/realtime";
import type { CodexConnectionResult } from "@mains/contracts/codex-connection";
import { toast } from "@/components/ui";
import type { AccountInfo, RateLimitInfo } from "@/lib/redux/api/providersApi";
import type { CodexAdapterConfig } from "../../../../shared/adapter.types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  updateConfig: vi.fn(),
  setMemorySetting: vi.fn(),
  resetMemories: vi.fn(),
  usage: vi.fn(),
  creditDetails: vi.fn(),
  consumeCredit: vi.fn(),
  dispatch: vi.fn(),
  selectVoice: vi.fn(),
  testConnection: vi.fn(),
  connection: { isLoading: false } as { isLoading: boolean; data?: CodexConnectionResult; error?: unknown },
  webSearchMode: undefined as CodexAdapterConfig["webSearchMode"],
  accountInfo: undefined as AccountInfo | undefined,
  voiceCatalog: vi.fn(() => ({ data: undefined as RealtimeVoiceCatalog | undefined })),
  voiceSettings: vi.fn((_props: { catalog?: RealtimeVoiceCatalog | null; onSelectVoice(voice: string): Promise<boolean> }) => null),
  allowedApprovalPolicies: null as string[] | null,
  allowedApprovalsReviewers: null as string[] | null,
  approvalsReviewer: undefined as CodexAdapterConfig["approvalsReviewer"],
  permissionProfile: "",
  memorySettings: {
    supported: true,
    memoriesEnabled: true,
    allowToolAssistedChats: true as boolean | null,
  },
}));

vi.mock("@/lib/transport", () => ({
  appEvents: { providers: { onRateLimitsUpdated: () => () => {} } },
}));
vi.mock("@/lib/redux/hooks", () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock("@/lib/redux/api", () => ({
  useGetProviderRateLimitsQuery: mocks.usage,
  useGetCodexResetCreditDetailsQuery: mocks.creditDetails,
  useGetProviderAccountInfoQuery: () => ({ data: mocks.accountInfo, isLoading: false }),
  useTestCodexConnectionMutation: () => [mocks.testConnection, mocks.connection],
  useGetProviderRealtimeVoicesQuery: mocks.voiceCatalog,
  useSelectProviderRealtimeVoiceMutation: () => [mocks.selectVoice, { isLoading: false }],
  useConsumeProviderRateLimitResetCreditMutation: () => [mocks.consumeCredit, { isLoading: false }],
  useGetCodexPermissionsQuery: () => ({ currentData: {
    allowedApprovalPolicies: mocks.allowedApprovalPolicies,
    allowedApprovalsReviewers: mocks.allowedApprovalsReviewers,
  } }),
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
    config: {
      sandboxMode: "workspace-write", permissionProfile: mocks.permissionProfile,
      webSearchMode: mocks.webSearchMode, approvalsReviewer: mocks.approvalsReviewer,
    },
    updateConfig: mocks.updateConfig,
    updating: false,
  }),
  ProviderSettingsLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ProviderAccountSection: ({ signedIn }: { signedIn: { title: string; description: string; plan: string } | null }) =>
    signedIn ? <div>{signedIn.title}<span>{signedIn.description}</span><span>{signedIn.plan}</span></div> : null,
  ProviderCliSection: () => null,
  ProviderUsageSection: ({ summaryAction, summary }: { summaryAction: ReactNode; summary?: { description?: string } }) =>
    <div>{summary?.description}{summaryAction}</div>,
  selectedSchemaLabel: () => "None",
}));
vi.mock("./structured-outputs-modal", () => ({ StructuredOutputsModal: () => null }));
vi.mock("./codex-voice-settings", () => ({ CodexVoiceSettings: mocks.voiceSettings }));
vi.mock("./home-card-settings", () => ({ HomeCardSettings: () => null }));

import CodexSettings from "./codex";

beforeEach(() => {
  mocks.usage.mockReset().mockReturnValue({ data: undefined, isLoading: false });
  mocks.creditDetails.mockReset().mockReturnValue({ currentData: null, isFetching: false });
  mocks.consumeCredit.mockReset().mockReturnValue({ unwrap: async () => "reset" });
  mocks.dispatch.mockClear();
  mocks.updateConfig.mockReset().mockResolvedValue(true);
  mocks.webSearchMode = undefined;
  mocks.allowedApprovalPolicies = null;
  mocks.allowedApprovalsReviewers = null;
  mocks.approvalsReviewer = undefined;
  mocks.permissionProfile = "";
  mocks.accountInfo = undefined;
  mocks.testConnection.mockReset();
  mocks.connection = { isLoading: false };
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
  it("keeps a fast connection test visibly loading and shows the result badges at the bottom", async () => {
    vi.useFakeTimers();
    try {
      const data: CodexConnectionResult = { steps: [
        { step: "cli", status: "passed", detail: "0.179.0" },
        { step: "appServer", status: "passed", detail: "App Server initialized." },
        { step: "account", status: "failed", detail: "Sign in to Codex, then test the connection again." },
      ] };
      mocks.testConnection.mockResolvedValue({ data });
      const view = render(<CodexSettings />);
      const button = screen.getByRole("button", { name: "Test connection" }) as HTMLButtonElement;
      expect(screen.getByText("Structured Output").compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
        .toBeTruthy();
      expect(mocks.testConnection).not.toHaveBeenCalled();

      fireEvent.click(button);
      expect(mocks.testConnection).toHaveBeenCalledOnce();
      mocks.connection = { isLoading: false, data };
      view.rerender(<CodexSettings />);
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(button.disabled).toBe(true);
      expect(screen.getByText("Testing Codex connection…").getAttribute("data-status-tone")).toBe("progress");
      expect(screen.queryByText("Connection test stopped at Sign-in.")).toBeNull();

      await act(async () => vi.advanceTimersByTimeAsync(350));
      expect(button.disabled).toBe(false);
      expect(screen.getByText("Connection test stopped at Sign-in.")).toBeTruthy();
      const cli = screen.getByText("Codex CLI", { exact: true }).closest("li")!;
      expect(within(cli).getByText("Passed").getAttribute("data-status-tone")).toBe("success");
      const account = screen.getByText("Sign-in").closest("li")!;
      expect(within(account).getByText("Failed").getAttribute("data-status-tone")).toBe("danger");
      expect(within(account).getByText("Sign in to Codex, then test the connection again.")).toBeTruthy();
      const catalog = screen.getByText("Model catalog", { exact: true }).closest("li")!;
      expect(within(catalog).getByText("Not run").getAttribute("data-status-tone")).toBe("neutral");

      fireEvent.click(button);
      expect(mocks.testConnection).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(650));
    } finally {
      vi.useRealTimers();
    }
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

describe("Codex reset credits", () => {
  const credit = { id: "earned", title: "Weekly reset", grantedAt: 10, expiresAt: 2_000_000_000,
    resetType: "codexRateLimits", status: "available" };
  const usage: RateLimitInfo = { accountId: "account-A", primary: { usedPercent: 92 },
    rateLimitResetCredits: { availableCount: 1, detailsSkipped: true } };
  const confirm = async () => {
    const alert = await screen.findByRole("alertdialog");
    await act(async () => { fireEvent.click(within(alert).getByRole("button", { name: /Use reset/ })); });
  };

  afterEach(() => vi.restoreAllMocks());

  it("requests details only for positive summary-only reads and never consumes a credit on open", () => {
    const view = render(<CodexSettings />);
    expect(mocks.creditDetails.mock.lastCall?.[1].skip).toBe(true);
    for (const rateLimitResetCredits of [{ availableCount: 0 }, { availableCount: 1, credits: [credit] }, { availableCount: 1 }]) {
      mocks.usage.mockReturnValue({ data: { ...usage, rateLimitResetCredits } });
      view.rerender(<CodexSettings />);
      expect(mocks.creditDetails.mock.lastCall?.[1].skip).toBe(true);
    }
    mocks.usage.mockReturnValue({ data: usage });
    mocks.creditDetails.mockReturnValue({ isFetching: true });
    view.rerender(<CodexSettings />);
    expect(mocks.creditDetails).toHaveBeenLastCalledWith({ accountId: "account-A", availableCount: 1 },
      expect.objectContaining({ skip: false, refetchOnFocus: false }));
    expect((screen.getByRole("button", { name: "Use reset" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
  });

  it("preserves the selected credit and idempotency key through an uncertain reply", async () => {
    vi.spyOn(toast, "error").mockReturnValue("");
    vi.spyOn(toast, "success").mockReturnValue("");
    mocks.usage.mockReturnValue({ data: usage });
    mocks.creditDetails.mockReturnValue({ currentData: { availableCount: 1, credits: [credit] }, isFetching: false });
    mocks.consumeCredit.mockReturnValueOnce({ unwrap: async () => { throw new Error("Lost response"); } });
    const view = render(<CodexSettings />);
    expect(screen.getByText(/Weekly reset · Expires/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
    await confirm();
    expect(mocks.consumeCredit).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex", params: { idempotencyKey: expect.any(String), creditId: "earned" },
    });
    mocks.usage.mockReturnValue({ data: { ...usage, rateLimitResetCredits: { availableCount: 0 } } });
    view.rerender(<CodexSettings />);
    await confirm();
    expect(mocks.consumeCredit.mock.calls[1]).toEqual(mocks.consumeCredit.mock.calls[0]);
  });

  it.each(["expired", "replaced", "reset"] as const)("rechecks eligibility before confirming a reset (%s)", async (change) => {
    vi.spyOn(toast, "error").mockReturnValue("");
    mocks.usage.mockReturnValue({ data: usage });
    const current = { ...credit, expiresAt: Math.floor(Date.now() / 1000) + 60 };
    mocks.creditDetails.mockReturnValue({ currentData: { availableCount: 1, credits: [current] }, isFetching: false });
    const view = render(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    if (change === "expired") vi.spyOn(Date, "now").mockReturnValue(current.expiresAt * 1000);
    if (change === "replaced") mocks.creditDetails.mockReturnValue({
      currentData: { availableCount: 1, credits: [{ ...credit, id: "replacement" }] }, isFetching: false,
    });
    if (change === "reset") mocks.usage.mockReturnValue({ data: { ...usage, primary: { usedPercent: 0 } } });
    view.rerender(<CodexSettings />);
    await confirm();
    expect(mocks.dispatch).toHaveBeenCalled();
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
  });

  it("refreshes a credit that expires between summary polls without opening a redemption", () => {
    mocks.usage.mockReturnValue({ data: usage, fulfilledTimeStamp: 90_000 });
    mocks.creditDetails.mockReturnValue({
      currentData: { availableCount: 1, credits: [{ ...credit, expiresAt: 100 }] }, isFetching: false,
    });
    const view = render(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    expect(mocks.dispatch).toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    mocks.usage.mockReturnValue({ data: usage, fulfilledTimeStamp: 110_000 });
    view.rerender(<CodexSettings />);
    expect(screen.getByRole("button", { name: "Refresh credits" })).toBeTruthy();
    expect(screen.queryByText(/Weekly reset/)).toBeNull();
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
  });

  it("offers a refresh when the credit count conflicts with an explicitly empty detail list", () => {
    mocks.usage.mockReturnValue({ data: usage });
    mocks.creditDetails.mockReturnValue({ currentData: { availableCount: 1, credits: [] }, isFetching: false });
    render(<CodexSettings />);
    expect(screen.queryByRole("button", { name: "Use reset" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh credits" })).toBeTruthy();
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
  });

  it("retains the legacy count-only redemption path and requests no detail read", async () => {
    vi.spyOn(toast, "success").mockReturnValue("");
    mocks.usage.mockReturnValue({ data: { ...usage, rateLimitResetCredits: { availableCount: 1 } } });
    render(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    await confirm();
    expect(mocks.consumeCredit).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex", params: { idempotencyKey: expect.any(String) },
    });
    expect(mocks.creditDetails.mock.lastCall?.[1].skip).toBe(true);
  });

  it("allows a read-only retry for mismatched details and refuses an open confirmation after an account change", async () => {
    vi.spyOn(toast, "error").mockReturnValue("");
    mocks.usage.mockReturnValue({ data: usage });
    const view = render(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh credits" }));
    expect(mocks.dispatch).toHaveBeenCalled();
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
    mocks.creditDetails.mockReturnValue({ currentData: { availableCount: 1, credits: [credit] }, isFetching: false });
    view.rerender(<CodexSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Use reset" }));
    mocks.usage.mockReturnValue({ data: { ...usage, accountId: "account-B" } });
    view.rerender(<CodexSettings />);
    await confirm();
    expect(mocks.consumeCredit).not.toHaveBeenCalled();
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

describe("Codex provider settings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("starts on Codex Default without saving an override and lists all three reviewers", () => {
    render(<CodexSettings />);
    const picker = screen.getByRole("button", { name: "Approval reviewer" });
    expect(picker.textContent).toBe("Codex Default");
    expect(screen.getByText(/Existing chats may keep their current reviewer/)).toBeTruthy();
    fireEvent.click(picker);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("option", { name: /Codex Default/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /Manual/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Auto Review/ })).toBeTruthy();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, "Codex Default", /Manual/, "user"],
    ["user", "Manual", /Auto Review/, "auto_review"],
    ["auto_review", "Auto Review", /Codex Default/, undefined],
  ] as const)("changes only the reviewer from %s", async (initial, label, next, value) => {
    mocks.approvalsReviewer = initial;
    const success = vi.spyOn(toast, "success").mockReturnValue("");
    render(<CodexSettings />);
    const picker = screen.getByRole("button", { name: "Approval reviewer" });
    expect(picker.textContent).toBe(label);
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: next }));
    expect(mocks.updateConfig.mock.calls).toStrictEqual([[{ approvalsReviewer: value }]]);
    await waitFor(() => expect(success).toHaveBeenCalledOnce());
  });

  it("lets users clear a reviewer blocked by managed policy without reporting a failed save as successful", async () => {
    mocks.allowedApprovalsReviewers = ["user"];
    mocks.approvalsReviewer = "auto_review";
    mocks.updateConfig.mockResolvedValueOnce(false);
    const success = vi.spyOn(toast, "success").mockReturnValue("");
    render(<CodexSettings />);
    const picker = screen.getByRole("button", { name: "Approval reviewer" });
    expect(picker.getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(picker);
    expect(screen.queryByRole("option", { name: /Auto Review/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Manual/ })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("option", { name: /Codex Default/ })); });
    expect(mocks.updateConfig.mock.calls).toStrictEqual([[{ approvalsReviewer: undefined }]]);
    expect(success).not.toHaveBeenCalled();
  });

  it("keeps approval policy and network access without a permission picker", () => {
    mocks.allowedApprovalPolicies = ["on-request", "untrusted"];
    render(<CodexSettings />);

    expect(screen.queryByRole("button", { name: "Codex permissions" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Allow network access" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approval policy" }));
    expect(screen.queryByRole("option", { name: /Never/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Untrusted/ }));
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({ approvalMode: "untrusted" });
  });

  it("respects network access from an existing permission profile", () => {
    mocks.permissionProfile = "project-edit";
    render(<CodexSettings />);

    expect(screen.getByText("Defined by profile")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Allow network access" })).toBeNull();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });
});
