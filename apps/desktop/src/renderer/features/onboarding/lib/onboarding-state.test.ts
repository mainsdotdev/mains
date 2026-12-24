import { describe, expect, it } from "vitest";
import { DEFAULT_APP_THEME_SETTINGS } from "@/lib/app-themes";
import type { Space } from "@/lib/redux/api/spaceApi";
import type { Provider } from "@/lib/redux/api/providersApi";
import {
  chooseOnboardingPreset,
  onboardingProviders,
} from "./onboarding-state";

const spaces = [
  {
    id: "claude",
    providerId: "claude_code",
    mode: "developer",
    sortOrder: 0,
    isArchived: false,
  },
  {
    id: "codex",
    providerId: "codex",
    mode: "developer",
    sortOrder: 1,
    isArchived: false,
  },
  {
    id: "cursor",
    providerId: "cursor",
    mode: "developer",
    sortOrder: 2,
    isArchived: true,
  },
  {
    id: "archived",
    providerId: "opencode",
    mode: "developer",
    sortOrder: 3,
    isArchived: true,
  },
] as Space[];
const providers = [
  { id: "claude_code", kind: "agent_runtime", isEnabled: true },
  { id: "codex", kind: "agent_runtime", isEnabled: true },
  { id: "cursor", kind: "agent_runtime", isEnabled: true },
  { id: "opencode", kind: "agent_runtime", isEnabled: true },
] as Provider[];
const detected = { claude: true, codex: true, cursor: true, opencode: true };

describe("onboarding choices", () => {
  it("never offers a retired agent even with stale server and CLI data", () => {
    const legacy = { ...spaces[0], id: "copilot", providerId: "copilot_cli" } as Space;
    const oldProvider = { ...providers[0], id: legacy.providerId };
    const oldDetection = { ...detected, copilot: true };
    const options = onboardingProviders([...providers, oldProvider], [...spaces, legacy], oldDetection, legacy.id);
    expect(options.map((option) => option.variant)).toEqual(["claude", "codex", "cursor", "opencode", "antigravity", "pi"]);
    expect(options.some((option) => option.space?.id === legacy.id)).toBe(false);
  });

  it("offers detected, enabled providers with a visible or restorable seeded space", () => {
    const options = onboardingProviders(providers, spaces, detected, "codex");
    expect(
      options
        .filter((option) => option.available)
        .map((option) => option.variant),
    ).toEqual(["claude", "codex", "cursor"]);
    expect(
      onboardingProviders(providers, spaces, undefined, "codex").some((option) => option.available),
    ).toBe(false);
    expect(spaces[2].isArchived).toBe(true);
  });

  it("keeps the selected provider's existing mode and excludes disabled providers", () => {
    const chat = { ...spaces[1], id: "codex-chat", mode: "chat" } as Space;
    const options = onboardingProviders(
      providers,
      [...spaces, chat],
      detected,
      chat.id,
    );
    expect(
      options.find((option) => option.variant === "codex")?.space?.id,
    ).toBe(chat.id);
    expect(
      onboardingProviders(
        providers.map((provider) => ({ ...provider, isEnabled: false })),
        spaces,
        detected,
        "codex",
      ).some((option) => option.available),
    ).toBe(false);
  });

  it("applies a preset to its supported modes without losing the other appearance", () => {
    const initial = DEFAULT_APP_THEME_SETTINGS.default;
    const shared = chooseOnboardingPreset(initial, "codex", "light");
    expect(shared.light.theme).toBe("codex");
    expect(shared.dark.theme).toBe("codex");
    const darkOnly = chooseOnboardingPreset(shared, "dracula", "dark");
    expect(darkOnly.light).toBe(shared.light);
    expect(darkOnly.dark.theme).toBe("dracula");
    expect(chooseOnboardingPreset(shared, "dracula", "light")).toBe(shared);
  });
});
