import type { MobileProviderSettings } from "@mains/contracts/mobile-provider-settings";
import { PROVIDER_IDS, type ProviderId } from "@mains/contracts/provider-ids";
import type { AccountInfo, RateLimitInfo } from "../../../shared/adapter.types";
import { codexSpendingRow, codexUsageBuckets } from "../../../shared/codex-spending";

function label(value: string | null | undefined, limit = 160): string | undefined {
  return value?.slice(0, limit).trim() || undefined;
}

export function mobileProviderAccount(account: AccountInfo["account"]): MobileProviderSettings["account"] {
  if (!account) return null;
  switch (account.type) {
    case "chatgpt":
      return { title: label(account.email) ?? "ChatGPT account", detail: label(account.workspaceName) ?? null, plan: label(account.planType) ?? null };
    case "claude":
    case "cursor":
      return { title: label(account.email) ?? "Signed in", plan: label(account.planType) ?? null };
    case "antigravity": return { title: "Signed in", plan: "Antigravity" };
    case "opencode": {
      const integrations = label(account.providers.slice(0, 12).map(name => label(name, 60)).filter(Boolean).join(", "), 360);
      return integrations ? { title: "Signed in", detail: integrations } : null;
    }
    case "apiKey": return { title: "Authentication", plan: "API Key" };
    case "amazonBedrock":
      return { title: "Amazon Bedrock", plan: account.usesCodexManagedCredentials ? "Managed credentials" : "AWS credentials" };
    case "gcp": return { title: "Google Cloud", plan: "Google Cloud credentials" };
    case "copilot": return null;
  }
}

export function mobileProviderCli(cli: AccountInfo["cli"], installed: boolean | undefined): MobileProviderSettings["cli"] {
  return { installed: installed ?? null, version: label(cli?.version, 80) ?? null, channel: label(cli?.channel, 40) ?? null,
    updatesWithMains: cli?.updateMethod === "app", compatibility: cli?.compatibility ?? null,
    minimumVersion: label(cli?.minimumVersion, 80) ?? null, outdated: cli?.outdated === true };
}

export function mobileProviderUsage(id: ProviderId, usage: RateLimitInfo): NonNullable<MobileProviderSettings["usage"]> {
  const codex = id === PROVIDER_IDS.codex;
  const buckets = codex ? codexUsageBuckets(usage) : new Map(Object.entries(usage.rateLimitsByLimitId ?? {}));
  if (!buckets.size) buckets.set(usage.limitId ?? "codex", usage);
  const priority = (id: string) => id === "codex" ? 0 : id === "base_model_inference" ? 1 : 2;
  const snapshots = Array.from(buckets).sort(([a], [b]) => codex ? priority(a) - priority(b) : 0).slice(0, 16);
  const spending: NonNullable<MobileProviderSettings["usage"]>["spending"] = [];
  const windows = snapshots.flatMap(([id, snapshot]) => {
    const group = codex ? id === "codex" ? "Advanced usage"
      : id === "base_model_inference" || snapshot.limitName === "gpt-reserve" ? "Model Reserve"
        : label((snapshot.limitName ?? id).replace(/[-_]/gu, " ")) : undefined;
    const cap = codex && codexSpendingRow(snapshot);
    if (cap) spending.push({ ...cap, group: group ?? null });
    return [snapshot.primary, snapshot.secondary].flatMap((window, index) => {
      if (!window || !Number.isFinite(window.usedPercent)) return [];
      const duration = window.windowDurationMins;
      let fallback = codex ? "Usage limit" : index === 0 ? "Primary" : "Secondary";
      if (codex && duration && duration > 0) {
        fallback = duration === 10_080 ? "Weekly usage limit" : duration === 1440 ? "Daily usage limit"
          : duration % 60 === 0 ? `${duration / 60} hour usage limit` : `${duration} minute usage limit`;
      }
      return [{ group: group ?? null, label: label(window.label ?? (!codex ? snapshot.limitName : undefined)) ?? fallback,
        usedPercent: Math.max(0, Math.min(100, window.usedPercent)), resetsAt: window.resetsAt ?? null,
        used: window.used ?? null, total: window.total ?? null }];
    });
  });
  const expiry = usage.rateLimitResetCredits?.credits?.reduce<number | undefined>((earliest, credit) =>
    credit.status === "available" && credit.expiresAt !== undefined ? Math.min(earliest ?? Infinity, credit.expiresAt) : earliest, undefined);
  return { windows, ...(spending.length ? { spending } : {}), resetCredits: usage.rateLimitResetCredits?.availableCount ?? null, resetCreditsExpireAt: expiry ?? null,
    ordinaryUsageAllowed: usage.ordinaryUsageAllowed ?? null };
}

export function mobileClaudeOutputStyle(value: unknown): string | null {
  return typeof value === "string" ? label(value) ?? null : null;
}
