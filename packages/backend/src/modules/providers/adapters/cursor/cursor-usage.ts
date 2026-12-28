import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { RateLimitInfo } from "../../../../../shared/adapter.types";
import { spawnProvider } from "../provider-process";

const MAX_OUTPUT_LENGTH = 64 * 1024;
const UNAVAILABLE = /(?:unknown|unrecognized) (?:command|subcommand)|unexpected argument ['"]?usage|run \/usage inside grok|(?:not (?:signed|logged) in|authentication required|please (?:sign|log) in)/i;

function parseCursorUsage(stdout: string): RateLimitInfo | null {
  const payload = JSON.parse(stdout) as {
    status?: unknown;
    period?: unknown;
    usedPercent?: unknown;
    resetsAt?: unknown;
  } | null;
  if (payload?.status !== "ok") return null;

  const { period, usedPercent, resetsAt } = payload;
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0) return null;
  const resetMs = typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;
  const label = period === "weekly" ? "Weekly usage limit"
    : period === "monthly" ? "Monthly usage limit"
      : "Included usage limit";

  return {
    limitId: PROVIDER_IDS.cursor,
    primary: {
      label,
      usedPercent: Math.min(100, usedPercent),
      ...(Number.isFinite(resetMs) && resetMs > 0 && { resetsAt: Math.floor(resetMs / 1000) }),
    },
  };
}

export function readCursorUsage(
  binary: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<RateLimitInfo | null> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawnProvider(binary, ["usage", "--json"], {
      cwd: env.HOME,
      env,
      signal,
      timeout: 15_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length <= MAX_OUTPUT_LENGTH) stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") resolve(null);
      else reject(signal.aborted ? signal.reason : new Error("Could not read Cursor account quota."));
    });
    child.once("close", (code) => {
      if (signal.aborted) { reject(signal.reason); return; }
      if (code !== 0) {
        if (UNAVAILABLE.test(`${stderr}\n${stdout}`)) resolve(null);
        else reject(new Error("Could not read Cursor account quota."));
        return;
      }
      try {
        if (stdout.length > MAX_OUTPUT_LENGTH) throw new Error("Quota response is too large.");
        resolve(parseCursorUsage(stdout));
      } catch {
        reject(new Error("Cursor returned an unreadable quota response."));
      }
    });
  });
}
