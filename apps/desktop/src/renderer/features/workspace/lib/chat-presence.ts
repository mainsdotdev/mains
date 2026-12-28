/** Which chats are on screen, counted per view so overlapping mounts stay correct. */
export function createChatPresence() {
  const views = new Map<symbol, string>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlySet<string> = new Set();

  function notify() {
    snapshot = new Set(views.values());
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    show(runId: string) {
      const view = Symbol();
      views.set(view, runId);
      notify();
      return () => { if (views.delete(view)) notify(); };
    },
  };
}
