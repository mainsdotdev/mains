import { describe, expect, it } from "vitest";
import { readSpendControlLimit } from "@mains/contracts/provider-usage";
import { codexSpendingRow, codexUsageBuckets } from "./codex-spending";

const cap = { limit: "100", used: "12.50", remainingPercent: 88, resetsAt: 1_800_000_000 };

describe("Codex spending", () => {
  it("defaults legacy caps to credits and formats decimal USD without floating-point rounding", () => {
    expect(codexSpendingRow({ individualLimit: cap })).toEqual({
      label: "Spending limit", amount: "12.50 of 100 credits used", usedPercent: 12, resetsAt: cap.resetsAt,
    });
    expect(codexSpendingRow({ individualLimit: { ...cap, unit: "usd", used: "0.001", limit: "9007199254740993.5" } }))
      .toMatchObject({ amount: "$0.001 of $9007199254740993.50 used" });
    expect(codexSpendingRow({ individualLimit: { ...cap, unit: "credit", limit: "1", used: "0.5" } }))
      .toMatchObject({ amount: "0.5 of 1 credit used" });
  });

  it.each(["usd", "credit"] as const)("suppresses the unlimited %s sentinel, meter and stale warning", (unit) => {
    const row = codexSpendingRow({
      individualLimit: { ...cap, unit, limit: "unlimited", remainingPercent: 100 }, spendControlReached: true,
    });
    expect(row).toEqual({
      label: "Spending limit", amount: unit === "usd" ? "$12.50 used" : "12.50 credits used",
      usedPercent: null, resetsAt: cap.resetsAt,
    });
  });

  it("honors finite limits even with an unlimited credit balance, and keeps explicit zero distinct from unlimited", () => {
    const credits = { hasCredits: true, unlimited: true };
    expect(codexSpendingRow({ credits })).toEqual({ label: "Credits", usedPercent: null });
    expect(codexSpendingRow({ credits, individualLimit: { ...cap, limit: "0", remainingPercent: -3 }, spendControlReached: true }))
      .toMatchObject({ amount: "12.50 of 0 credits used", usedPercent: 100, reached: true });
    expect(codexSpendingRow({ individualLimit: { ...cap, remainingPercent: 105 } })?.usedPercent).toBe(0);
  });

  it.each([{ unit: "eur" }, { used: "-1" }, { used: "NaN" }, { limit: "no cap" },
    { used: "2".repeat(65) }, { resetsAt: NaN }, { remainingPercent: Infinity }])(
    "ignores malformed or unsupported spending values %j", (invalid) => {
      expect(readSpendControlLimit({ ...cap, ...invalid })).toBeUndefined();
    },
  );

  it("deduplicates root and model caps while honoring explicit clears", () => {
    const usage = { limitId: "codex", individualLimit: cap, rateLimitsByLimitId: { codex: { primary: { usedPercent: 25 } } } };
    const buckets = codexUsageBuckets(usage);
    expect(buckets.size).toBe(1);
    expect(buckets.get("codex")?.individualLimit).toEqual(cap);
    const cleared = codexUsageBuckets({ ...usage, rateLimitsByLimitId: { codex: { individualLimit: null } } });
    expect(cleared.get("codex")?.individualLimit).toBeNull();
  });
});
