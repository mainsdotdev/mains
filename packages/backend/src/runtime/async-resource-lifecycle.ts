export interface ResourceSnapshot<T> { value: T; fetchedAt: number }
export interface ResourceReadContext { signal: AbortSignal; assertCurrent(): void; retainUntilSettled(): void }

/** Abandon one consumer without inventing native cancellation for its source. */
export function awaitResourceResult<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void promise.catch(() => {}); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(
      (value) => { signal.removeEventListener("abort", abort); resolve(value); },
      (error) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}

/** Keyed discovery ownership. Native I/O and response validation stay in adapters. */
export function createAsyncResourceLifecycle<T>(options: {
  /** Share concurrent discovery without retaining per-session keys, errors or results. */
  inFlightOnly?: boolean;
  ttlMs?: number;
  /** Release snapshots when their TTL ends, even if the key is never read again. */
  evictOnExpiry?: boolean;
  retryMs?: number;
  /** Double the delay on consecutive failures up to this limit. */
  maxRetryMs?: number;
  prepare?(key: string, context: ResourceReadContext): Promise<ResourceSnapshot<T> | undefined>;
  load?(key: string, context: ResourceReadContext): Promise<T>;
  /** Some provider DTOs carry a fallback/error instead of rejecting the read. */
  cacheIf?(value: T): boolean;
  publish?(key: string, snapshot: ResourceSnapshot<T>, context: ResourceReadContext): Promise<void> | void;
}) {
  type Flight = { controller: AbortController; promise: Promise<ResourceSnapshot<T>>; consumers: number; settled: boolean; retained: boolean };
  type Entry = { snapshot?: ResourceSnapshot<T>; prepared: boolean; retryAt: number; retryDelay: number; error?: unknown; flight?: Flight; expiryTimer?: ReturnType<typeof setTimeout> };
  const entries = new Map<string, Entry>();
  const publications = new Map<string, Promise<unknown>>();
  const initialRetry = options.retryMs ?? 0;
  const maxRetry = options.maxRetryMs ?? initialRetry;
  const ttlMs = options.ttlMs ?? 0;
  let closed = false;
  const retired = () => new DOMException("This discovery cache was retired.", "AbortError");
  const fresh = (snapshot?: ResourceSnapshot<T>) => snapshot !== undefined &&
    Date.now() >= snapshot.fetchedAt && Date.now() - snapshot.fetchedAt < ttlMs;

  function releaseIdleEntry(key: string, entry: Entry) {
    if (entry.flight || entries.get(key) !== entry) return;
    if (options.inFlightOnly || (options.evictOnExpiry && !entry.snapshot && entry.retryAt <= Date.now())) entries.delete(key);
  }

  function evictSnapshot(key: string, entry: Entry) {
    clearTimeout(entry.expiryTimer);
    entry.expiryTimer = undefined;
    entry.snapshot = undefined;
    releaseIdleEntry(key, entry);
  }

  function storeSnapshot(key: string, entry: Entry, snapshot: ResourceSnapshot<T>) {
    entry.snapshot = snapshot;
    if (!options.evictOnExpiry || !Number.isFinite(ttlMs)) return;
    clearTimeout(entry.expiryTimer);
    const expiresAt = snapshot.fetchedAt + ttlMs;
    function expire() {
      if (entries.get(key) !== entry || entry.snapshot !== snapshot) return;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) { evictSnapshot(key, entry); return; }
      entry.expiryTimer = setTimeout(expire, Math.min(remaining, 0x7fffffff));
      entry.expiryTimer.unref();
    }
    expire();
  }

  function read(key = "", { signal, force = false, load }: {
    signal?: AbortSignal;
    force?: boolean;
    /** For native handles acquired before discovery admission (e.g. an SDK client). */
    load?: (context: ResourceReadContext) => Promise<T>;
  } = {}): Promise<ResourceSnapshot<T>> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (closed) return Promise.reject(retired());
    let entry = entries.get(key);
    if (!entry) { entry = { prepared: false, retryAt: 0, retryDelay: initialRetry }; entries.set(key, entry); }
    const owned = entry;
    if (!owned.flight) {
      if (!force && fresh(owned.snapshot)) return Promise.resolve(owned.snapshot!);
      if (!force && Date.now() < owned.retryAt) return Promise.reject(owned.error);
      const controller = new AbortController();
      const context: ResourceReadContext = { signal: controller.signal, assertCurrent() {
        controller.signal.throwIfAborted();
        if (closed || entries.get(key) !== owned || owned.flight !== flight) throw retired();
      }, retainUntilSettled() { context.assertCurrent(); flight.retained = true; } };
      const flight: Flight = { controller, consumers: 0, settled: false, retained: false,
        promise: Promise.resolve().then(async () => {
          context.assertCurrent();
          if (!owned.prepared) {
            const seed = await options.prepare?.(key, context); context.assertCurrent();
            owned.prepared = true;
            if (seed && Number.isFinite(seed.fetchedAt) && seed.fetchedAt >= 0 && seed.fetchedAt <= Date.now()) storeSnapshot(key, owned, seed);
            if (!force && fresh(owned.snapshot)) return owned.snapshot!;
          }
          const loader = load ?? (options.load && ((context: ResourceReadContext) => options.load!(key, context)));
          if (!loader) throw new Error("No discovery loader was provided.");
          const value = await loader(context); context.assertCurrent();
          const snapshot = { value, fetchedAt: Date.now() };
          if (options.inFlightOnly || (options.cacheIf && !options.cacheIf(value))) return snapshot;
          // A replacement cannot publish ahead of an older admitted native write.
          const previous = publications.get(key) ?? Promise.resolve();
          const publication = previous.catch(() => {}).then(async () => {
            context.assertCurrent(); await options.publish?.(key, snapshot, context); context.assertCurrent();
            owned.retryAt = 0; owned.retryDelay = initialRetry; owned.error = undefined;
            storeSnapshot(key, owned, snapshot);
          });
          publications.set(key, publication);
          const clear = () => { if (publications.get(key) === publication) publications.delete(key); };
          void publication.then(clear, clear);
          await publication;
          return snapshot;
        }).catch((error: unknown) => {
          if (!controller.signal.aborted && entries.get(key) === owned && owned.flight === flight) {
            owned.error = error;
            owned.retryAt = Date.now() + owned.retryDelay;
            owned.retryDelay = Math.min(maxRetry, owned.retryDelay * 2);
          }
          throw error;
        }),
      };
      owned.flight = flight;
      const settle = () => {
        flight.settled = true;
        if (owned.flight !== flight) return;
        owned.flight = undefined;
        releaseIdleEntry(key, owned);
      };
      void flight.promise.then(settle, settle);
    }
    const flight = owned.flight;
    flight.consumers++;
    return new Promise<ResourceSnapshot<T>>((resolve, reject) => {
      let settled = false;
      const finish = (success: boolean, value: unknown) => {
        if (settled) return;
        settled = true; signal?.removeEventListener("abort", abort); flight.controller.signal.removeEventListener("abort", retire);
        flight.consumers--;
        if (!flight.consumers && !flight.settled && !flight.retained) {
          if (owned.flight === flight) owned.flight = undefined;
          releaseIdleEntry(key, owned);
          flight.controller.abort();
        }
        if (success) resolve(value as ResourceSnapshot<T>); else reject(value);
      };
      const abort = () => finish(false, signal!.reason);
      const retire = () => finish(false, flight.controller.signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      flight.controller.signal.addEventListener("abort", retire, { once: true });
      void flight.promise.then((value) => finish(true, value), (error) => finish(false, error));
    });
  }
  function invalidate(key?: string) {
    const targets = key === undefined ? [...entries.entries()] : [...entries.entries()].filter(([candidate]) => candidate === key);
    for (const [id, entry] of targets) {
      entries.delete(id);
      clearTimeout(entry.expiryTimer);
      entry.flight?.controller.abort(retired());
    }
  }
  return { read, invalidate,
    isReading: (key = "") => Boolean(entries.get(key)?.flight),
    peek(key = "") {
      const entry = entries.get(key);
      if (options.evictOnExpiry && entry?.snapshot && Date.now() - entry.snapshot.fetchedAt >= ttlMs) evictSnapshot(key, entry);
      return entry?.snapshot;
    },
    dispose() { closed = true; invalidate(); },
  };
}
