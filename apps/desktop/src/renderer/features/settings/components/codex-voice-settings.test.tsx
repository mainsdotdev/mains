// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { CodexVoiceSettings } from "./codex-voice-settings";

const mocks = vi.hoisted(() => ({
  orb: vi.fn((_props: { getAudioLevels(time: number): { input: number; output: number }; orbStyle?: string; color?: string }) => null),
}));
vi.mock("../../workspace/components/voice-orb", () => ({ VoiceOrb: mocks.orb }));

let audio: PreviewAudio[];
let nextPlay: Promise<void> | undefined;
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

class PreviewAudio extends EventTarget {
  src: string;
  pause = vi.fn();
  load = vi.fn();
  removeAttribute = vi.fn((name: string) => { if (name === "src") this.src = ""; });
  play: ReturnType<typeof vi.fn>;

  constructor(src: string) {
    super();
    this.src = src;
    const pending = nextPlay;
    nextPlay = undefined;
    this.play = vi.fn(() => pending ?? Promise.resolve());
    audio.push(this);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  audio = [];
  nextPlay = undefined;
  vi.stubGlobal("Audio", PreviewAudio);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

function props(): ComponentProps<typeof CodexVoiceSettings> {
  return {
    config: {},
    catalog: { voices: ["cove", "maple", "juniper"], defaultVoice: "cove" },
    loading: false, updating: false,
    onUpdate: vi.fn(async () => true), onSelectVoice: vi.fn(async () => true), onRetry: vi.fn(),
  };
}

async function chooseVoice(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Voice" })); });
  await act(async () => { fireEvent.click(screen.getByRole("option", { name })); });
}

describe("Codex voice preview", () => {
  it("plays the English recording for each account voice on demand without changing the account", () => {
    const options = props();
    const voices = ["fathom", "vale", "maple", "cove", "glimmer", "bubbie", "orbit", "ember", "juniper", "breeze",
      "aube", "rivage", "sonna", "miko", "neer", "leher", "himari", "rindo", "haetsal", "hanul", "viola",
      "rio", "tonada", "faro", "arrullo", "tinta"];
    const voiceNames = { fathom: "Arbor", glimmer: "Sol", orbit: "Spruce", rindo: "Rindō" };
    const voiceDetails = Object.fromEntries(voices.map((id) => [
      id, { previewUrl: `https://persistent.oaistatic.com/voice/previews/${id}.en.sample.m4a` },
    ]));
    const view = render(<CodexVoiceSettings {...options} />);
    for (const [index, selectedVoice] of voices.entries()) {
      const catalog = { voices, defaultVoice: voices[0], accountPreference: { selectedVoice, voiceNames, voiceDetails } };
      view.rerender(<CodexVoiceSettings {...options} catalog={catalog} />);
      expect(audio).toHaveLength(index);
      fireEvent.click(screen.getByRole("button", { name: /^Preview .+ voice$/ }));
      expect(audio[index].src).toBe(voiceDetails[selectedVoice].previewUrl);
      expect(audio[index].play).toHaveBeenCalledOnce();
      act(() => { audio[index].dispatchEvent(new Event("ended")); });
    }
    expect(audio).toHaveLength(26);
    expect(options.onSelectVoice).not.toHaveBeenCalled();
    expect(options.onUpdate).not.toHaveBeenCalled();
  });

  it("groups new voices by their advertised accent, previews in English and saves only the native ID", async () => {
    const options = props();
    const previewUrl = "https://persistent.oaistatic.com/voice/previews/new.en.abc.m4a";
    options.catalog = {
      voices: ["cove", "new"], defaultVoice: "cove",
      accountPreference: {
        selectedVoice: "cove", voiceNames: { new: "Future" },
        voiceDetails: { new: { accent: "French", description: "Warm and calm", previewUrl } },
      },
    };
    render(<CodexVoiceSettings {...options} />);
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    const french = screen.getByRole("group", { name: "French" });
    const option = within(french).getByRole("option", { name: /Future/ });
    expect(option.textContent).toContain("Warm and calm");
    expect(audio).toHaveLength(0);
    await act(async () => { fireEvent.click(option); });
    expect(audio[0].src).toBe(previewUrl);
    expect(options.onSelectVoice).toHaveBeenCalledExactlyOnceWith("new");
    expect(options.onUpdate).not.toHaveBeenCalled();
    expect(screen.getByText("Future")).toBeTruthy();
  });

  it("does not load a non-English recording from a paired backend and uses the latest catalog on replay", () => {
    const options = props();
    const catalog = (lang: string) => ({
      voices: ["aube"], defaultVoice: "aube",
      accountPreference: { selectedVoice: "aube", voiceNames: {},
        voiceDetails: { aube: { previewUrl: `https://persistent.oaistatic.com/voice/previews/aube.${lang}.1234.m4a` } } },
    });
    const view = render(<CodexVoiceSettings {...options} catalog={catalog("tr")} />);
    const preview = () => screen.getByRole("button", { name: "Preview Aube voice" }) as HTMLButtonElement;
    expect(preview().disabled).toBe(true);
    view.rerender(<CodexVoiceSettings {...options} catalog={catalog("en")} />);
    expect(audio).toHaveLength(0);
    fireEvent.click(preview());
    expect(audio[0].src).toContain("aube.en.1234.m4a");
    expect(options.onSelectVoice).not.toHaveBeenCalled();
  });

  it.each([["Sphere", "sphere"], ["Aurora", "aurora"]] as const)("saves %s and updates the preview while retaining its current playback", async (label, orbStyle) => {
    const options = props();
    const view = render(<CodexVoiceSettings {...options} />);
    expect(mocks.orb.mock.calls.at(-1)![0].orbStyle).toBe("cloud");
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    const read = mocks.orb.mock.calls.at(-1)![0].getAudioLevels;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Orb style" })); });
    await act(async () => { fireEvent.click(screen.getByRole("option", { name: label })); });
    expect(options.onUpdate).toHaveBeenCalledExactlyOnceWith({ voiceOrbStyle: orbStyle });
    view.rerender(<CodexVoiceSettings {...options} config={{ voiceOrbStyle: orbStyle, voiceOrbColor: "amber" }} />);
    expect(mocks.orb.mock.calls.at(-1)![0].orbStyle).toBe(orbStyle);
    expect(mocks.orb.mock.calls.at(-1)![0].color).toBe("amber");
    expect(mocks.orb.mock.calls.at(-1)![0].getAudioLevels).toBe(read);
    expect(audio).toHaveLength(1);
    expect(audio[0].pause).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Stop voice preview" })).toBeTruthy();
  });

  it("does not play on mount, persisted settings refresh, or orb color changes", () => {
    const options = props();
    const view = render(<CodexVoiceSettings {...options} />);
    view.rerender(<CodexVoiceSettings {...options} loading />);
    view.rerender(<CodexVoiceSettings {...options} config={{ realtimeVoice: "maple", voiceOrbColor: "rose" }} />);
    expect(audio).toHaveLength(0);
    expect(options.onUpdate).not.toHaveBeenCalled();
    expect(options.onSelectVoice).not.toHaveBeenCalled();
  });

  it("shows the ChatGPT voice over an older local preference and only saves on selection", async () => {
    const options = props();
    options.config = { realtimeVoice: "cove" };
    options.catalog = {
      voices: ["cove", "maple", "juniper"], defaultVoice: "maple",
      accountPreference: { selectedVoice: "maple", voiceNames: { maple: "Maple (ChatGPT)" } },
    };
    render(<CodexVoiceSettings {...options} />);
    expect(screen.getByRole("button", { name: "Preview Maple (ChatGPT) voice" })).toBeTruthy();
    expect(screen.getByText(/Saved to your ChatGPT account/)).toBeTruthy();
    expect(options.onSelectVoice).not.toHaveBeenCalled();
    await chooseVoice("Juniper");
    expect(options.onSelectVoice).toHaveBeenCalledExactlyOnceWith("juniper");
    expect(options.onUpdate).not.toHaveBeenCalled();
  });

  it("plays a selected voice immediately while its preference is still being saved", async () => {
    let save!: (saved: boolean) => void;
    const options = props();
    options.onSelectVoice = vi.fn(() => new Promise<boolean>((resolve) => { save = resolve; }));
    const view = render(<CodexVoiceSettings {...options} />);
    await chooseVoice("Maple");
    expect(audio).toHaveLength(1);
    expect(audio[0].src).toContain("maple.en.wav");
    expect(audio[0].play).toHaveBeenCalledOnce();
    expect(options.onSelectVoice).toHaveBeenCalledWith("maple");
    expect(screen.getByRole("button", { name: "Stop voice preview" })).toBeTruthy();
    await act(async () => save(true));
    view.rerender(<CodexVoiceSettings {...options} config={{ realtimeVoice: "maple" }} />);
    expect(audio).toHaveLength(1);
    expect(audio[0].pause).not.toHaveBeenCalled();
  });

  it("replaces a sample and ignores a late rejection or event from the old one", async () => {
    let reject!: (reason: Error) => void;
    nextPlay = new Promise<void>((_, rejectPlay) => { reject = rejectPlay; });
    render(<CodexVoiceSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    const first = audio[0];
    await chooseVoice("Maple");
    expect(first.pause).toHaveBeenCalledOnce();
    expect(first.src).toBe("");
    expect(first.load).toHaveBeenCalledOnce();
    expect(audio[1].play).toHaveBeenCalledOnce();
    await act(async () => {
      reject(new Error("Aborted by new selection"));
      first.dispatchEvent(new Event("error"));
      first.dispatchEvent(new Event("ended"));
    });
    expect(audio[1].pause).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Stop voice preview" })).toBeTruthy();
    expect(screen.queryByText(/Unable to play/)).toBeNull();
  });

  it("stops and releases playback on request and when leaving settings", () => {
    const view = render(<CodexVoiceSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop voice preview" }));
    expect(audio[0].pause).toHaveBeenCalledOnce();
    expect(audio[0].src).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    view.unmount();
    expect(audio[0].pause).toHaveBeenCalledOnce();
    expect(audio[1].pause).toHaveBeenCalledOnce();
    expect(audio[1].src).toBe("");
    expect(audio[1].load).toHaveBeenCalledOnce();
  });

  it("returns to replay when a sample ends and can play again", () => {
    render(<CodexVoiceSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    act(() => audio[0].dispatchEvent(new Event("ended")));
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    expect(audio).toHaveLength(2);
    expect(audio[1].play).toHaveBeenCalledOnce();
  });

  it.each(["rejected", "media error"])("shows a retryable preview error after %s", async (failure) => {
    if (failure === "rejected") nextPlay = Promise.reject(new Error("Playback unavailable"));
    render(<CodexVoiceSettings {...props()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
      if (failure === "media error") audio[0].dispatchEvent(new Event("error"));
    });
    expect(screen.getByText("Unable to play this voice preview. Try again.")).toBeTruthy();
    expect(audio[0].pause).toHaveBeenCalledOnce();
    expect(audio[0].src).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
    expect(audio[1].play).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Unable to play/)).toBeNull();
  });

  it("stops the selected sample if saving the preference fails", async () => {
    const options = props();
    options.onSelectVoice = vi.fn(async () => false);
    render(<CodexVoiceSettings {...options} />);
    await chooseVoice("Maple");
    expect(audio[0].play).toHaveBeenCalledOnce();
    expect(audio[0].pause).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Preview Cove voice" })).toBeTruthy();
  });

  it("groups the available voices by language inside the select and still saves unclassified voices", async () => {
    const options = props();
    options.catalog!.voices = ["future", "tinta", "faro", "rindo-account", "cove", "vale", "aube", "maple", "rivage", "arbor"];
    options.catalog!.accountPreference = { selectedVoice: "cove", voiceNames: { "rindo-account": "Rindō" } };
    const view = render(<CodexVoiceSettings {...options} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Voice" })); });
    const groups = within(screen.getByRole("listbox")).getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "French", "English (United Kingdom)", "English (United States)", "Japanese",
      "Spanish (Argentina)", "Spanish (Mexico)", "Other voices",
    ]);
    expect(within(groups[0]).getAllByRole("option").map((option) => option.textContent)).toEqual(["AubeNo preview", "RivageNo preview"]);
    expect(within(groups[1]).getAllByRole("option").map((option) => option.textContent)).toEqual(["Arbor", "Vale"]);
    expect(within(groups[2]).getAllByRole("option").map((option) => option.textContent)).toEqual(["Maple", "Cove"]);
    expect(within(groups[3]).getByRole("option", { name: /Rindō/ })).toBeTruthy();
    expect(within(groups[4]).getByRole("option", { name: /Faro/ })).toBeTruthy();
    expect(within(groups[5]).getByRole("option", { name: /Tinta/ })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("option", { name: /^Future\s*No preview$/ })); });
    expect(options.onSelectVoice).toHaveBeenCalledWith("future");
    expect(audio).toHaveLength(0);
    options.catalog!.accountPreference.selectedVoice = "future";
    view.rerender(<CodexVoiceSettings {...options} />);
    expect((screen.getByRole("button", { name: "Preview Future voice" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("No preview is available for this voice.")).toBeTruthy();
  });

  it("feeds actual preview volume to the orb without per-frame renders and clears it on stop", async () => {
    let amplitude = 0;
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const analyser = { fftSize: 0, disconnect: vi.fn(), getFloatTimeDomainData: (samples: Float32Array) => samples.fill(amplitude) };
    const context = {
      state: "running", destination: {}, close: vi.fn(async () => {}),
      createMediaElementSource: vi.fn(() => source), createAnalyser: vi.fn(() => analyser),
    };
    vi.stubGlobal("AudioContext", vi.fn(function () { return context; }));
    const options = props();
    const view = render(<CodexVoiceSettings {...options} />);
    const read = mocks.orb.mock.calls.at(-1)![0].getAudioLevels;
    expect(read(0)).toEqual({ input: 0, output: 0 });
    await chooseVoice("Maple");
    amplitude = 0.08;
    const renders = mocks.orb.mock.calls.length;
    const first = read(0).output;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.35);
    expect(read(100).output).toBeGreaterThan(first);
    expect(mocks.orb.mock.calls).toHaveLength(renders);
    expect(context.createMediaElementSource).toHaveBeenCalledWith(audio[0]);
    view.rerender(<CodexVoiceSettings {...options} config={{ realtimeVoice: "maple", voiceOrbColor: "rose" }} />);
    expect(mocks.orb.mock.calls.at(-1)![0].getAudioLevels).toBe(read);
    expect(context.createMediaElementSource).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Stop voice preview" }));
    expect(read(200)).toEqual({ input: 0, output: 0 });
    expect(context.close).toHaveBeenCalledOnce();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(analyser.disconnect).toHaveBeenCalledOnce();
  });
});

it("does not stop a replacement sample when an earlier voice-preference save fails late", async () => {
  let complete!: (saved: boolean) => void;
  const options = props();
  options.onSelectVoice = vi.fn().mockReturnValueOnce(new Promise<boolean>((resolve) => { complete = resolve; })).mockResolvedValue(true);
  render(<CodexVoiceSettings {...options} />);
  await chooseVoice("Maple"); await chooseVoice("Juniper");
  expect(audio[0].pause).toHaveBeenCalledOnce(); expect(audio[1].play).toHaveBeenCalledOnce();
  await act(async () => { complete(false); });
  expect(audio[1].pause).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Stop voice preview" })).toBeTruthy();
});

it("does not stop replay started after a pending voice preference was manually stopped", async () => {
  let complete!: (saved: boolean) => void; const options = props();
  options.onSelectVoice = vi.fn(() => new Promise<boolean>((resolve) => { complete = resolve; }));
  render(<CodexVoiceSettings {...options} />); await chooseVoice("Maple");
  fireEvent.click(screen.getByRole("button", { name: "Stop voice preview" })); fireEvent.click(screen.getByRole("button", { name: "Preview Cove voice" }));
  await act(async () => { complete(false); }); expect(audio[1].pause).not.toHaveBeenCalled();
});
it.each(["rejected", "thrown"])("settles preview ownership when saving a voice is %s", async (failure) => {
  const options = props(); options.onSelectVoice = vi.fn(() => { if (failure === "thrown") throw new Error("Save failed"); return Promise.reject(new Error("Save failed")); });
  render(<CodexVoiceSettings {...options} />); await chooseVoice("Maple");
  expect(audio[0].pause).toHaveBeenCalledOnce(); expect(screen.getByRole("button", { name: "Preview Cove voice" })).toBeTruthy();
});
