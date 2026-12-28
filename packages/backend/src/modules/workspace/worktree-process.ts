import { stripVTControlCharacters } from "node:util";
import { killNativeProcess, spawnNativeProcess } from "../../runtime/native-process";
import { WORKTREE_CANCELED } from "@mains/contracts/workspace-intake";

// This tail is for an explicitly opened local/connected chat only. Never include
// the shell invocation, environment, or process output in a persisted artifact.
export function displaySetupOutput(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/^.*(?:authorization|api[_-]?key|access[_-]?key|password|passwd|secret|token|private[_-]?key|bearer\s|https?:\/\/[^/\s]+@|\bsk-[\w-]{12,}|\bgh[pousr]_\w{12,}).*$/gim, "[redacted]")
    .slice(-12_000);
}

/** Terminate the script's entire process group, including package managers.
 * Keep the checkout claimed until the child closes, even after cancellation. */
export function runWorktreeSetup(script: string, cwd: string, signal: AbortSignal, write: (text: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const windows = process.platform === "win32";
    const child = spawnNativeProcess(windows ? "cmd" : "/bin/sh", [windows ? "/c" : "-c", script], {
      cwd, detached: !windows, stdio: ["ignore", "pipe", "pipe"],
    });
    let failure: Error | undefined;
    let force: NodeJS.Timeout | undefined;
    const kill = (name: NodeJS.Signals) => {
      try {
        if (!windows && child.pid) process.kill(-child.pid, name);
        else killNativeProcess(child, name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") failure ??= error as Error;
      }
    };
    const stop = () => {
      if (force) return;
      kill("SIGTERM");
      force = setTimeout(() => kill("SIGKILL"), 2000);
      force.unref();
    };
    const timeout = setTimeout(() => {
      failure = new Error("Setup timed out after 5 minutes.");
      stop();
    }, 300_000);
    timeout.unref();
    const fail = (error: Error) => { failure ??= error; stop(); };
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding("utf8");
      stream?.on("data", write);
      stream?.on("error", fail);
    }
    child.on("error", fail);
    signal.addEventListener("abort", stop, { once: true });
    child.once("close", (code, termination) => {
      clearTimeout(timeout);
      clearTimeout(force);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(new Error(WORKTREE_CANCELED));
      else if (failure || code !== 0) reject(failure ?? new Error(`Setup exited with ${termination ?? code}.`));
      else resolve();
    });
  });
}
