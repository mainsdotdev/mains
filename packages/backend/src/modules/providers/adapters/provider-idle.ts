export const PROVIDER_IDLE_MS = 2 * 60_000;

/** An idle deadline should never keep the backend alive. */
export function createProviderIdleTimer(timeoutMs: number, expire: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    timer = undefined;
  }
  return {
    clear,
    reset() {
      clear();
      timer = setTimeout(() => { timer = undefined; expire(); }, timeoutMs);
      timer.unref();
    },
  };
}
