import { describe, it, expect } from "vitest";
import { PROVIDER_IDS } from "../../shared/provider-ids";
import {
  PROVIDER_VARIANTS,
  getProviderVariant,
  getProviderVariantById,
  pickDefaultEffort,
  type ProviderVariant,
} from "./provider-variants";

const VARIANTS: Exclude<ProviderVariant, "history">[] = ["claude", "codex", "cursor", "opencode", "antigravity", "pi"];

describe("provider variant descriptor", () => {
  it("maps each variant to its canonical provider id", () => {
    expect(getProviderVariant("claude").providerId).toBe(PROVIDER_IDS.claude);
    expect(getProviderVariant("codex").providerId).toBe(PROVIDER_IDS.codex);
    expect(getProviderVariant("cursor").providerId).toBe(PROVIDER_IDS.cursor);
    expect(getProviderVariant("opencode").providerId).toBe(PROVIDER_IDS.opencode);
  });

  it("defaults Pi to Full Access without planning, steering or forks", () => {
    expect(getProviderVariantById(PROVIDER_IDS.pi)).toMatchObject({
      variant: "pi", permissionKey: "permissionMode", permissionDefault: "full-access",
      supportsPlanMode: false, supportsTurnSteer: false, enableForkRun: false,
    });
  });

  it("keeps historical Copilot metadata outside the selectable variants", () => {
    const history = getProviderVariantById("copilot_cli");
    expect(history?.variant).toBe("history");
    expect(history?.enableForkRun).toBe(false);
    expect(Object.values(PROVIDER_VARIANTS)).not.toContain(history);
  });

  it("pins the permission config-key contract (must match what the drivers read)", () => {
    expect(getProviderVariant("claude").permissionKey).toBe("permissionMode");
    expect(getProviderVariant("codex").permissionKey).toBe("sandboxMode");
    expect(getProviderVariant("cursor").permissionKey).toBe("mode");
    expect(getProviderVariant("opencode").permissionKey).toBe("agent");
  });

  it("pins the effort key and thinking/effort coupling", () => {
    // Codex infers "thinking on" from the reasoning-effort value.
    expect(getProviderVariant("codex").thinkingCoupledToEffort).toBe(true);
    expect(getProviderVariant("claude").thinkingCoupledToEffort).toBe(false);
    expect(getProviderVariant("cursor").thinkingCoupledToEffort).toBe(false);
    expect(getProviderVariant("codex").effortKey).toBe("modelReasoningEffort");
    expect(getProviderVariant("claude").effortKey).toBe("effortLevel");
    expect(getProviderVariant("cursor").effortKey).toBe("effortLevel");
  });

  it("gives every variant an effort default the composer can seed", () => {
    for (const v of VARIANTS) {
      expect(getProviderVariant(v).effortDefault).toBe("medium");
    }
  });

  it("pins fast-mode style: codex uses the service tier, others a boolean", () => {
    expect(getProviderVariant("codex").fastMode).toEqual({
      kind: "serviceTier",
      key: "serviceTier",
      on: "fast",
      match: ["fast", "priority"],
    });
    for (const v of ["claude", "cursor"] as const) {
      expect(getProviderVariant(v).fastMode).toEqual({ kind: "boolean", key: "fastMode" });
    }
  });

  it("pins capability flags (ultracode→Claude, plan/goal→Codex)", () => {
    expect(getProviderVariant("claude").supportsUltracode).toBe(true);
    for (const v of ["codex", "cursor"] as const) {
      expect(getProviderVariant(v).supportsUltracode).toBe(false);
    }
    expect(getProviderVariant("codex").supportsPlanMode).toBe(true);
    expect(getProviderVariant("codex").supportsGoalMode).toBe(true);
    for (const v of ["claude", "cursor"] as const) {
      expect(getProviderVariant(v).supportsPlanMode).toBe(false);
      expect(getProviderVariant(v).supportsGoalMode).toBe(false);
    }
  });

  it("pins skills availability (Claude + Codex only)", () => {
    expect(getProviderVariant("claude").supportsSkills).toBe(true);
    expect(getProviderVariant("codex").supportsSkills).toBe(true);
    expect(getProviderVariant("cursor").supportsSkills).toBe(false);
  });

  it("gives every variant an icon and a self-consistent variant key", () => {
    for (const v of VARIANTS) {
      const d = PROVIDER_VARIANTS[v];
      expect(d.variant).toBe(v);
      expect(typeof d.icon).toBe("function");
    }
  });
});

describe("pickDefaultEffort", () => {
  it("takes the preferred level when the model advertises it", () => {
    expect(pickDefaultEffort(["low", "medium", "high"], "medium")).toBe("medium");
  });

  it("clamps to the nearest advertised level instead of the priciest one", () => {
    expect(pickDefaultEffort(["low", "high", "xhigh", "max"], "medium")).toBe("low");
    expect(pickDefaultEffort(["high", "xhigh", "max"], "medium")).toBe("high");
    expect(pickDefaultEffort(["minimal", "low"], "medium")).toBe("low");
  });

  it("returns nothing for a model with no effort levels", () => {
    // Cursor "auto" — the composer must leave effort unset here.
    expect(pickDefaultEffort([], "medium")).toBe("");
    expect(pickDefaultEffort(undefined, "medium")).toBe("");
  });

  it("falls back to the highest level when nothing is rankable", () => {
    expect(pickDefaultEffort(["fast", "slow"], "medium")).toBe("slow");
    expect(pickDefaultEffort(["low", "high"], "turbo")).toBe("high");
  });
});

describe("claude permission defaults", () => {
  it("agrees with the shared install default", async () => {
    // Four places used to carry this independently and had drifted: the seed,
    // the driver fallback, the settings fallback, and this descriptor — which
    // is what the composer toolbar shows before a run overrides it.
    const { DEFAULT_CLAUDE_PERMISSION_MODE } = await import(
      "../../shared/claude-permission-modes"
    );
    expect(getProviderVariant("claude").permissionDefault).toBe(
      DEFAULT_CLAUDE_PERMISSION_MODE,
    );
  });
});
