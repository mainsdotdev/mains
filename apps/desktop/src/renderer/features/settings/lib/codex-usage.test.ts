import { describe, expect, it } from "vitest";
import type { RateLimitInfo } from "../../../../shared/adapter.types";
import {
  buildCodexUsageRows,
  codexUsageBucketLabel,
  mergeCodexRateLimitUpdate,
} from "./codex-usage";

const fullRateLimits: RateLimitInfo = {
  limitId: "codex",
  ordinaryUsageAllowed: true,
  primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 100 },
  secondary: { usedPercent: 90, windowDurationMins: 10080, resetsAt: 200 },
  rateLimitsByLimitId: {
    codex: {
      limitId: "codex",
      primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 100 },
      secondary: {
        usedPercent: 90,
        windowDurationMins: 10080,
        resetsAt: 200,
      },
    },
    base_model_inference: {
      limitId: "base_model_inference",
      limitName: "gpt-reserve",
      normalModelSlug: "gpt-5.6-luna",
      primary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 300 },
    },
  },
  rateLimitResetCredits: { availableCount: 1 },
};

describe("Codex usage presentation", () => {
  it("does not confuse a malformed ordinary window with an unlimited spending cap", () => {
    expect(buildCodexUsageRows({ primary: { usedPercent: null as unknown as number } })).toEqual([]);
    expect(buildCodexUsageRows({ secondary: { usedPercent: NaN } })).toEqual([]);
  });

  it("shows caps with no usage windows and never duplicates the primary bucket", () => {
    const cap = { limit: "50", used: "12", remainingPercent: 76, resetsAt: 1910000000 };
    expect(buildCodexUsageRows({
      limitId: "codex", individualLimit: { ...cap, unit: "usd" },
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent: 25, windowDurationMins: 300 } },
        base_model_inference: { individualLimit: { ...cap, limit: "unlimited", remainingPercent: 100 }, spendControlReached: true },
      },
    })).toEqual([
      { key: "codex:primary", label: "5 hour usage limit", group: "Advanced usage", usedPercent: 25 },
      { key: "codex:spending", group: "Advanced usage", label: "Spending limit",
        amount: "$12.00 of $50.00 used", usedPercent: 24, resetsAt: cap.resetsAt },
      { key: "base_model_inference:spending", group: "Model Reserve", label: "Spending limit",
        amount: "12 credits used", usedPercent: null, resetsAt: cap.resetsAt },
    ]);
    expect(buildCodexUsageRows({ individualLimit: cap })).toEqual([
      expect.objectContaining({ amount: "12 of 50 credits used", usedPercent: 24 }),
    ]);
  });

  it("shows advanced and model-reserve buckets as distinct groups", () => {
    expect(buildCodexUsageRows(fullRateLimits)).toEqual([
      {
        key: "codex:primary",
        group: "Advanced usage",
        label: "5 hour usage limit",
        usedPercent: 37,
        resetsAt: 100,
      },
      {
        key: "codex:secondary",
        group: "Advanced usage",
        label: "Weekly usage limit",
        usedPercent: 90,
        resetsAt: 200,
      },
      {
        key: "base_model_inference:primary",
        group: "Luna Reserve",
        label: "Weekly usage limit",
        usedPercent: 2,
        resetsAt: 300,
      },
    ]);
  });

  it("derives future reserve labels from the model slug", () => {
    expect(
      codexUsageBucketLabel("base_model_inference", {
        limitName: "gpt-reserve",
        normalModelSlug: "gpt-6-nova-mini",
      }),
    ).toBe("Nova Mini Reserve");
  });
});

describe("mergeCodexRateLimitUpdate", () => {
  it("updates and clears the correct spending cap even without a bucket ID", () => {
    const individualLimit = { used: "8", limit: "8", remainingPercent: 0, resetsAt: 1810000000 };
    const limited = mergeCodexRateLimitUpdate(fullRateLimits, { individualLimit, spendControlReached: true });
    expect(buildCodexUsageRows(limited)[2]).toMatchObject({ amount: "8 of 8 credits used", reached: true });
    const partial = mergeCodexRateLimitUpdate(limited, { primary: { usedPercent: 70 } });
    expect(buildCodexUsageRows(partial)[2]).toMatchObject({ amount: "8 of 8 credits used" });
    const cleared = mergeCodexRateLimitUpdate(partial, { individualLimit: null, spendControlReached: null });
    expect(buildCodexUsageRows(cleared).some((row) => row.amount)).toBe(false);
    expect(cleared.rateLimitResetCredits).toEqual({ availableCount: 1 });
    const switched = mergeCodexRateLimitUpdate({ ...limited, accountId: "old" }, { accountId: "new", limitId: "codex" });
    expect(switched.rateLimitResetCredits).toBeUndefined();
    expect(switched.individualLimit).toBeUndefined();
  });

  it("updates the advanced snapshot without dropping reserve metadata", () => {
    const merged = mergeCodexRateLimitUpdate(fullRateLimits, {
      limitId: "codex",
      primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 400 },
      secondary: { usedPercent: 91, windowDurationMins: 10080, resetsAt: 500 },
    });

    expect(merged).toMatchObject({
      ordinaryUsageAllowed: true,
      primary: { usedPercent: 42 },
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent: 42 } },
        base_model_inference: {
          normalModelSlug: "gpt-5.6-luna",
          primary: { usedPercent: 2 },
        },
      },
      rateLimitResetCredits: { availableCount: 1 },
    });
  });

  it("updates only the reserve bucket for a reserve push", () => {
    const merged = mergeCodexRateLimitUpdate(fullRateLimits, {
      limitId: "base_model_inference",
      limitName: "gpt-reserve",
      normalModelSlug: "gpt-5.6-luna",
      primary: { usedPercent: 5, windowDurationMins: 10080, resetsAt: 600 },
    });

    expect(merged.primary?.usedPercent).toBe(37);
    expect(
      merged.rateLimitsByLimitId?.base_model_inference?.primary?.usedPercent,
    ).toBe(5);
    expect(merged.rateLimitsByLimitId?.codex?.primary?.usedPercent).toBe(37);
  });
});
