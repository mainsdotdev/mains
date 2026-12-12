/**
 * Startup animation gate. `index.css` forces every animation/transition to 0s
 * while `<html>` lacks the `app-ready` class, so opens/closes render instantly
 * during launch. Work that needs live animations (e.g. the dropdown prewarm)
 * subscribes via `onAppReady()`.
 */

const READY_CLASS = "app-ready";

let ready = false;
const waiters: Array<() => void> = [];

export function isAppReady(): boolean {
  return ready;
}

function markAppReady(): void {
  if (ready) return;
  ready = true;
  document.documentElement.classList.add(READY_CLASS);
  for (const waiter of waiters.splice(0)) waiter();
}

/**
 * Run as a mount effect inside PersistGate in either renderer. An idle callback
 * registered while importing the app can otherwise fire on the empty document.
 */
export function scheduleAppReady() {
  if (ready) return;

  let cancelled = false;
  let idle: number | undefined;
  let fallback: number | undefined;
  const deadline = window.setTimeout(finish, 2500);
  let frame = window.requestAnimationFrame(() => {
    if (typeof window.requestIdleCallback === "function") {
      idle = window.requestIdleCallback(afterPaint);
    } else {
      fallback = window.setTimeout(afterPaint, 1500);
    }
  });

  function afterPaint() {
    // Initial layout can itself start loading the fonts we need to wait for.
    const nextFrame = () => {
      if (!cancelled) frame = window.requestAnimationFrame(finish);
    };
    Promise.resolve(document.fonts?.ready).then(nextFrame, nextFrame);
  }

  function cancel() {
    cancelled = true;
    window.clearTimeout(deadline);
    window.clearTimeout(fallback);
    window.cancelAnimationFrame(frame);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  }

  function finish() {
    if (cancelled) return;
    cancel();
    markAppReady();
  }

  return cancel;
}

/** Run `callback` once the app is ready (immediately if it already is). Returns an unsubscribe. */
export function onAppReady(callback: () => void): () => void {
  if (ready) {
    callback();
    return () => {};
  }
  waiters.push(callback);
  return () => {
    const index = waiters.indexOf(callback);
    if (index !== -1) waiters.splice(index, 1);
  };
}
