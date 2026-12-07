/** Keeps Finder launches attached to their app even while the desktop starts. */
export function createHtmlAppLaunches(initialAppId: string | null, open: (id: string) => void, fromShim = false) {
  const pending = new Set(initialAppId ? [initialAppId] : []);
  let ready = false;
  let mainWindowRequested = !initialAppId && !fromShim;

  return {
    shouldOpenMainWindow(): boolean {
      return mainWindowRequested;
    },
    requestMainWindow(): void {
      mainWindowRequested = true;
    },
    request(id: string): void {
      if (ready) open(id);
      else pending.add(id);
    },
    start(): void {
      ready = true;
      for (const id of pending) open(id);
      pending.clear();
    },
  };
}
