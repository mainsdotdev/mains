import { createResourceLifecycle, type ResourceScope } from "../../../../runtime/resource-lifecycle";
import { createProviderIdleTimer } from "../provider-idle";
import type { CodexAppServer } from "./codex-app-server.client";

/** Owns initialization, crash recovery and explicit shutdown as one operation.
 * Recovery joins the retired child's close before reopening; an explicit close
 * invalidates those waiters so they cannot resurrect the server after shutdown. */
export function createCodexServerLifecycle(isRunning: () => boolean, idle?: {
  timeoutMs: number;
  busy(): boolean;
  onCloseError(error: unknown): void;
}) {
  const resource = createResourceLifecycle<CodexAppServer>("Codex app-server");
  let recovery: Promise<void> | undefined;
  let shutdownRevision = 0;
  let operations = 0;
  let idleSuspended = false;
  let idleRetired = false;
  let retirementFailed = false;
  const idleTimer = idle && createProviderIdleTimer(idle.timeoutMs, () => {
    if (idleSuspended || operations || !resource.ready || !isRunning()) return;
    if (idle.busy()) { armIdle(); return; }
    idleRetired = true;
    void retire().catch(idle.onCloseError);
  });

  function armIdle() {
    if (!idleSuspended && !operations && resource.ready && isRunning()) idleTimer?.reset();
  }

  function retire(): Promise<void> {
    idleTimer?.clear();
    if (recovery) return recovery;
    const closing = resource.close();
    recovery = closing;
    const clear = (failed: boolean) => {
      if (recovery !== closing) return;
      recovery = undefined;
      retirementFailed = failed;
    };
    void closing.then(() => clear(false), () => clear(true));
    return closing;
  }

  function afterRetirement<T>(work: () => Promise<T>): Promise<T> {
    if (retirementFailed || (resource.ready && !isRunning())) retire();
    if (!recovery) return work();
    const revision = shutdownRevision;
    return recovery.then(() => {
      if (revision !== shutdownRevision) {
        throw new Error("Codex app-server initialization was canceled by close");
      }
      return work();
    });
  }

  return {
    get ready() { return resource.ready; },
    get canWakeFromIdle() { return idleRetired && !idleSuspended; },
    start(acquire: (scope: ResourceScope) => Promise<CodexAppServer>): Promise<CodexAppServer> {
      idleTimer?.clear();
      // Exit may precede close. Both paths must join the same retirement.
      const opening = afterRetirement(() => resource.start(acquire));
      if (idleTimer) void opening.then(() => {
        idleRetired = false;
        armIdle();
      }, () => {});
      return opening;
    },
    track<Args extends unknown[], T>(work: (...args: Args) => Promise<T>): (...args: Args) => Promise<T> {
      return async (...args) => {
        operations++;
        idleTimer?.clear();
        try {
          // Enter discovery only after the old server's close has invalidated
          // its caches, so a new reader does not capture a retired scope.
          return await afterRetirement(() => work(...args));
        }
        finally { operations--; armIdle(); }
      };
    },
    armIdle,
    suspendIdle() { idleSuspended = true; idleTimer?.clear(); },
    retire,
    close(): Promise<void> {
      idleTimer?.clear();
      idleRetired = false;
      shutdownRevision++;
      recovery = undefined;
      retirementFailed = false;
      return resource.close();
    },
  };
}
