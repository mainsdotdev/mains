import type { NativeImage, WebContents } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { createBrowserOverlayFrame } from "./browser-overlay-frame";

afterEach(() => vi.useRealTimers());

it.each(["deadline", "dismissal"])("drops a late capture after %s", async (reason) => {
  vi.useFakeTimers();
  const frames = createBrowserOverlayFrame();
  const send = vi.fn();
  const host = { send, isDestroyed: () => false } as unknown as WebContents;
  let deliver!: (image: NativeImage) => void;
  const contents = { capturePage: () => new Promise<NativeImage>((resolve) => { deliver = resolve; }) } as unknown as WebContents;
  const capture = frames.prepare(host, contents, "tab-1", "https://example.com/", () => true);

  if (reason === "deadline") await vi.runAllTimersAsync();
  else frames.clear();
  await capture;
  deliver({
    isEmpty: () => false, getSize: () => ({ width: 900, height: 500 }), toDataURL: () => "data:image/png;base64,YQ==",
  } as NativeImage);
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  frames.clear();
});
