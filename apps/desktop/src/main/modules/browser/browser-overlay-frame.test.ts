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
  const capture = frames.prepare(host, [{ contents, tabId: "tab-1", url: "https://example.com/", isCurrent: () => true }]);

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

it("keeps both native pages visible until both preview frames have painted", async () => {
  const frames = createBrowserOverlayFrame();
  const send = vi.fn();
  const host = { send, isDestroyed: () => false } as unknown as WebContents;
  const contents = { capturePage: async () => ({
    isEmpty: () => false, getSize: () => ({ width: 500, height: 400 }), toDataURL: () => "data:image/png;base64,YQ==",
  }) } as unknown as WebContents;
  const painted = vi.fn();
  const capture = frames.prepare(host, ["left", "right"].map(tabId => ({
    contents, tabId, url: "https://example.com/" + tabId, isCurrent: () => true,
  }))).then(painted);
  await Promise.resolve();
  expect(send.mock.calls.map(([, frame]) => frame.tabId)).toEqual(["left", "right"]);
  frames.ready(host, send.mock.calls[1][1].id);
  await Promise.resolve();
  expect(painted).not.toHaveBeenCalled();
  frames.ready(host, send.mock.calls[0][1].id);
  await capture;
  expect(painted).toHaveBeenCalledOnce();
  frames.clear();
  expect(send.mock.calls.at(-1)?.[1]).toBeNull();
});
