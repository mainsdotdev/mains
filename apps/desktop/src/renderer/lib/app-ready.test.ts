// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");
let idle: () => void;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", vi.fn((callback: () => void) => {
    idle = callback;
    return 1;
  }));
  vi.stubGlobal("cancelIdleCallback", vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("app-ready");
  if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
  else Reflect.deleteProperty(document, "fonts");
});

describe("renderer startup", () => {
  it("samples fonts after the first frame and idle, then notifies once on a later frame", async () => {
    const { scheduleAppReady, onAppReady, isAppReady } = await import("./app-ready");
    const notify = vi.fn();
    onAppReady(notify);
    scheduleAppReady();
    expect(window.requestIdleCallback).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    let resolveFonts!: () => void;
    const fonts = new Promise<void>((resolve) => { resolveFonts = resolve; });
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: fonts } });
    idle();
    await vi.advanceTimersByTimeAsync(100);
    expect(isAppReady()).toBe(false);
    resolveFonts();
    await fonts;
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(document.documentElement.classList.contains("app-ready")).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("retires both the pending idle callback and stale font completions on remount", async () => {
    const { scheduleAppReady, isAppReady } = await import("./app-ready");
    const cleanup = scheduleAppReady();
    vi.advanceTimersToNextFrame();
    cleanup?.();
    expect(window.cancelIdleCallback).toHaveBeenCalledWith(1);

    const stop = scheduleAppReady();
    vi.advanceTimersToNextFrame();
    idle();
    stop?.();
    await vi.advanceTimersByTimeAsync(3000);
    expect(isAppReady()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the wait even when fonts never settle", async () => {
    const { scheduleAppReady, isAppReady } = await import("./app-ready");
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: new Promise(() => {}) } });
    scheduleAppReady();
    vi.advanceTimersToNextFrame();
    idle();
    vi.advanceTimersByTime(2500);
    expect(isAppReady()).toBe(true);
  });

  it("uses the timer fallback on renderers without idle callbacks", async () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    const { scheduleAppReady, isAppReady } = await import("./app-ready");
    scheduleAppReady();
    vi.advanceTimersToNextFrame();
    await vi.advanceTimersByTimeAsync(1500);
    expect(isAppReady()).toBe(false);
    vi.advanceTimersToNextFrame();
    expect(isAppReady()).toBe(true);
  });
});
