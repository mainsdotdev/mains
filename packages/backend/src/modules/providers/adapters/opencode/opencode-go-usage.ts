import type { RateLimitInfo, RateLimitSnapshotInfo } from "../../../../../shared/adapter.types";

export const OPENCODE_GO_ID = "opencode-go";
const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const WINDOWS = [
  { id: "rolling", label: "5 hour usage limit" },
  { id: "weekly", label: "Weekly usage limit" },
  { id: "monthly", label: "Monthly usage limit" },
] as const;

/** The CLI exports every saved account for the requested integration. */
export function activeOpenCodeGoKey(stdout: string): string | undefined {
  let records: unknown;
  try { records = JSON.parse(stdout); }
  catch { return undefined; }
  if (!Array.isArray(records)) return undefined;

  const active = records.find((record) => record?.integrationID === OPENCODE_GO_ID && record?.active === true);
  const value = active?.value;
  return value?.type === "key" && typeof value.key === "string" ? value.key.trim() || undefined : undefined;
}

export async function readOpenCodeGoUsage(apiKey: string, signal: AbortSignal): Promise<RateLimitInfo | null> {
  const response = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return null;
    throw new Error("Could not read OpenCode Go quota.");
  }

  const payload = await response.json() as {
    usage?: Partial<Record<(typeof WINDOWS)[number]["id"], { status?: unknown; percent?: unknown; resetsAt?: unknown }>>;
  } | null;
  const buckets: Record<string, RateLimitSnapshotInfo> = {};
  for (const { id, label } of WINDOWS) {
    const window = payload?.usage?.[id];
    if (!window || (window.status !== "ok" && window.status !== "rate-limited")) continue;
    if (typeof window.percent !== "number" || !Number.isFinite(window.percent) || window.percent < 0) continue;
    const resetMs = typeof window.resetsAt === "string" ? Date.parse(window.resetsAt) : NaN;
    buckets[id] = {
      limitId: id,
      primary: {
        label,
        usedPercent: window.status === "rate-limited" ? 100 : Math.min(100, window.percent),
        ...(Number.isFinite(resetMs) && resetMs > 0 && { resetsAt: Math.floor(resetMs / 1000) }),
      },
    };
  }
  if (!Object.keys(buckets).length) throw new Error("OpenCode Go returned an unreadable quota response.");
  return { limitId: OPENCODE_GO_ID, rateLimitsByLimitId: buckets };
}
