// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useVoicePreview } from "./use-voice-preview";
let nextPlay: (() => Promise<void>) | undefined;
class PreviewAudio extends EventTarget {
  static all: PreviewAudio[] = [];
  private source = "";
  crossOrigin: string | null = null;
  originAtAssignment: string | null = null;
  get src() { return this.source; }
  set src(value: string) {
    if (value) this.originAtAssignment = this.crossOrigin;
    this.source = value;
  }
  paused = true; ended = false;
  pause = vi.fn(() => { this.paused = true; });
  load = vi.fn(); removeAttribute = vi.fn((name: string) => { if (name === "src") this.src = ""; });
  play: ReturnType<typeof vi.fn>;
  constructor(src = "") {
    super(); this.src = src; const effect = nextPlay; nextPlay = undefined;
    this.play = vi.fn(() => { this.paused = false; return effect ? effect() : Promise.resolve(); }); PreviewAudio.all.push(this);
  }
}
class Context {
  static all: Context[] = [];
  state = "running"; destination = {};
  source = { connect: vi.fn(), disconnect: vi.fn() };
  analyser = { fftSize: 0, disconnect: vi.fn(), getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.08) };
  close = vi.fn(async () => { this.state = "closed"; }); resume = vi.fn(async () => { this.state = "running"; });
  createMediaElementSource = vi.fn(() => this.source); createAnalyser = vi.fn(() => this.analyser);
  constructor() { Context.all.push(this); }
}
const Wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
beforeEach(() => { PreviewAudio.all = []; Context.all = []; nextPlay = undefined; vi.stubGlobal("Audio", PreviewAudio); vi.stubGlobal("AudioContext", Context); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const english = (voice: string) => `https://persistent.oaistatic.com/voice/previews/${voice}.en.bidibidi.m4a`;

it("sets anonymous CORS before assigning a remote sample and never follows a successful recording with a local one", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("fathom", english("fathom")); });
  const remote = PreviewAudio.all[0];
  expect(remote.src).toBe(english("fathom"));
  expect(remote.originAtAssignment).toBe("anonymous");
  expect(view.result.current.getAudioLevels(100).output).toBeGreaterThan(0);
  act(() => { remote.dispatchEvent(new Event("ended")); remote.dispatchEvent(new Event("error")); });
  expect(PreviewAudio.all).toHaveLength(1);
  expect(view.result.current).toMatchObject({ playingVoice: null, error: null });
});

it.each([["fathom", "arbor", "media error"], ["glimmer", "sol", "rejection"], ["orbit", "spruce", "throw"]])(
  "falls back from %s to bundled %s once on %s and retains the selection's cancel handle", async (voice, local, failure) => {
    if (failure === "rejection") nextPlay = () => Promise.reject(new Error("Offline"));
    if (failure === "throw") nextPlay = () => { throw new Error("Unsupported codec"); };
    const view = renderHook(useVoicePreview, { wrapper: Wrapper });
    let cancel!: () => void;
    await act(async () => {
      cancel = view.result.current.play(voice, english(voice));
      if (failure === "media error") PreviewAudio.all[0].dispatchEvent(new Event("error"));
    });
    expect(PreviewAudio.all).toHaveLength(2);
    const [remote, bundled] = PreviewAudio.all;
    expect(remote.pause).toHaveBeenCalledOnce();
    expect(Context.all[0].close).toHaveBeenCalledOnce();
    expect(bundled.src).toContain(`${local}.en.wav`);
    expect(bundled.play).toHaveBeenCalledOnce();
    expect(view.result.current).toMatchObject({ playingVoice: voice, error: null });
    act(() => { cancel(); remote.dispatchEvent(new Event("error")); });
    expect(bundled.pause).toHaveBeenCalledOnce();
    expect(Context.all[1].close).toHaveBeenCalledOnce();
    expect(view.result.current).toMatchObject({ playingVoice: null, error: null });
    expect(PreviewAudio.all).toHaveLength(2);
  },
);

it.each(["stop", "replace", "unmount", "fallback"])("ignores late remote failures after %s", async (action) => {
  let reject!: (error: Error) => void;
  nextPlay = () => new Promise<void>((_resolve, fail) => { reject = fail; });
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("cove", english("cove")); });
  const remote = PreviewAudio.all[0];
  act(() => {
    if (action === "replace") view.result.current.play("aube", english("aube"));
    else if (action === "unmount") view.unmount();
    else if (action === "fallback") remote.dispatchEvent(new Event("error"));
    else view.result.current.stop();
  });
  await act(async () => {
    reject(new Error("Late rejection"));
    remote.dispatchEvent(new Event("error"));
    remote.dispatchEvent(new Event("ended"));
  });
  expect(remote.pause).toHaveBeenCalledOnce();
  if (action === "replace" || action === "fallback") {
    expect(PreviewAudio.all).toHaveLength(2);
    expect(view.result.current).toMatchObject({ playingVoice: action === "replace" ? "aube" : "cove", error: null });
    expect(PreviewAudio.all[1].pause).not.toHaveBeenCalled();
  } else expect(PreviewAudio.all).toHaveLength(1);
});

it("allows a remote-only voice to be retried without substituting a different voice", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("aube", english("aube")); PreviewAudio.all[0].dispatchEvent(new Event("error")); });
  expect(PreviewAudio.all).toHaveLength(1);
  expect(view.result.current.error).toContain("Unable to play");
  act(() => { view.result.current.play("aube", english("aube")); });
  expect(PreviewAudio.all[1].src).toBe(english("aube"));
  expect(view.result.current).toMatchObject({ playingVoice: "aube", error: null });
});

it("times out a stalled connection, releases it and ignores a late start", async () => {
  vi.useFakeTimers();
  let start!: () => void;
  nextPlay = () => new Promise<void>((resolve) => { start = resolve; });
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("cove", english("cove")); });
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(PreviewAudio.all[0].pause).toHaveBeenCalledOnce();
  expect(PreviewAudio.all[1].src).toContain("cove.en.wav");
  await act(async () => { start(); await vi.advanceTimersByTimeAsync(10_000); });
  expect(view.result.current).toMatchObject({ playingVoice: "cove", error: null });
  expect(PreviewAudio.all).toHaveLength(2);
});

it("does not time out a recording after playback has started", async () => {
  vi.useFakeTimers();
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  await act(async () => { view.result.current.play("aube", english("aube")); });
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(PreviewAudio.all[0].pause).not.toHaveBeenCalled();
  expect(view.result.current).toMatchObject({ playingVoice: "aube", error: null });
});

it("turns a synchronous play failure into a retryable error and releases the acquired sample", () => {
  nextPlay = () => { throw new Error("Playback unavailable"); };
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { expect(() => view.result.current.play("cove")).not.toThrow(); });
  expect(view.result.current.playingVoice).toBeNull(); expect(view.result.current.error).toContain("Unable to play");
  expect(PreviewAudio.all[0].pause).toHaveBeenCalledOnce(); expect(PreviewAudio.all[0].src).toBe(""); expect(Context.all[0].close).toHaveBeenCalledOnce();
});

it("releases the remaining graph and media resources when one native cleanup throws", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); act(() => { view.result.current.play("cove"); });
  Context.all[0].source.disconnect.mockImplementationOnce(() => { throw new Error("Already detached"); });
  act(() => { expect(() => view.result.current.play("maple")).not.toThrow(); });
  expect(Context.all[0].analyser.disconnect).toHaveBeenCalledOnce(); expect(Context.all[0].close).toHaveBeenCalledOnce();
  expect(PreviewAudio.all[0].src).toBe(""); expect(PreviewAudio.all[0].load).toHaveBeenCalledOnce();
  expect(view.result.current.playingVoice).toBe("maple"); expect(PreviewAudio.all[1].play).toHaveBeenCalledOnce();
});

it("preserves native playback and releases analysis when context resume throws synchronously", () => {
  vi.stubGlobal("AudioContext", vi.fn(function () {
    const context = new Context(); context.state = "suspended";
    context.resume.mockImplementationOnce(() => { throw new Error("Resume unavailable"); }); return context;
  }));
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("cove"); });
  expect(PreviewAudio.all[0].play).toHaveBeenCalledOnce(); expect(view.result.current.error).toBeNull();
  expect(Context.all[0].close).toHaveBeenCalledOnce(); expect(Context.all[0].createMediaElementSource).not.toHaveBeenCalled();
  expect(view.result.current.getAudioLevels(0)).toEqual({ input: 0, output: 0 });
});

it("stays silent on mount and does not acquire media through callbacks retained after unmount", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); const previous = view.result.current;
  expect(PreviewAudio.all).toHaveLength(0); view.unmount();
  act(() => { previous.play("cove"); previous.stop(); });
  expect(PreviewAudio.all).toHaveLength(0); expect(Context.all).toHaveLength(0);
  expect(previous.getAudioLevels(100)).toEqual({ input: 0, output: 0 });
});
it("binds cancellation to its attempt even after playing away and back to the same voice", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); let cancel!: () => void;
  act(() => { cancel = view.result.current.play("cove"); view.result.current.play("maple"); view.result.current.play("cove"); cancel(); });
  expect(view.result.current.playingVoice).toBe("cove"); expect(PreviewAudio.all).toHaveLength(3);
  expect(PreviewAudio.all[0].pause).toHaveBeenCalledOnce(); expect(PreviewAudio.all[1].pause).toHaveBeenCalledOnce(); expect(PreviewAudio.all[2].pause).not.toHaveBeenCalled();
});
it("ignores an old play rejection and terminal events while a replacement owns playback", async () => {
  let reject!: (error: Error) => void;
  nextPlay = () => new Promise<void>((_resolve, fail) => { reject = fail; });
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); act(() => { view.result.current.play("cove"); });
  const previous = PreviewAudio.all[0]; act(() => { view.result.current.play("maple"); });
  await act(async () => { reject(new Error("Old rejection")); previous.dispatchEvent(new Event("error")); previous.dispatchEvent(new Event("ended")); });
  expect(view.result.current).toMatchObject({ playingVoice: "maple", error: null }); expect(PreviewAudio.all[1].pause).not.toHaveBeenCalled(); expect(Context.all[1].close).not.toHaveBeenCalled();
});
it.each(["stop", "ended", "error"])("releases one media graph after %s and stays silent through duplicate terminals", async (terminal) => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); const read = view.result.current.getAudioLevels;
  act(() => { view.result.current.play("cove"); }); expect(read(100).output).toBeGreaterThan(0);
  await act(async () => {
    if (terminal === "stop") view.result.current.stop(); else PreviewAudio.all[0].dispatchEvent(new Event(terminal));
    PreviewAudio.all[0].dispatchEvent(new Event("ended")); PreviewAudio.all[0].dispatchEvent(new Event("error")); view.result.current.stop();
  });
  expect(view.result.current.getAudioLevels).toBe(read); expect(read(200)).toEqual({ input: 0, output: 0 });
  expect(PreviewAudio.all[0].pause).toHaveBeenCalledOnce(); expect(PreviewAudio.all[0].load).toHaveBeenCalledOnce(); expect(Context.all[0].close).toHaveBeenCalledOnce();
});
it("returns a retryable error for a missing sample without acquiring another audio graph", () => {
  const view = renderHook(useVoicePreview, { wrapper: Wrapper });
  act(() => { view.result.current.play("cove"); view.result.current.play("future-voice"); });
  expect(view.result.current).toMatchObject({ playingVoice: null, error: "No preview is available for this voice." }); expect(PreviewAudio.all).toHaveLength(1);
  act(() => { view.result.current.play("maple"); }); expect(view.result.current).toMatchObject({ playingVoice: "maple", error: null });
});
it("handles failed media construction and allows retry without restarting the hook", () => {
  vi.stubGlobal("Audio", vi.fn(function () { throw new Error("No media support"); }));
  const view = renderHook(useVoicePreview, { wrapper: Wrapper }); act(() => { view.result.current.play("cove"); });
  expect(view.result.current.error).toContain("Unable to play"); expect(Context.all).toHaveLength(0);
  vi.stubGlobal("Audio", PreviewAudio); act(() => { view.result.current.play("cove"); }); expect(view.result.current.playingVoice).toBe("cove");
});
