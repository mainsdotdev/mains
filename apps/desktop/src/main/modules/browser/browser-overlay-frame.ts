import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import type { BrowserOverlayFrame } from "../../../shared/browser-overlay-frame";

const FRAME_DEADLINE_MS = 220;
const MAX_FRAME_EDGE = 1600;

export function createBrowserOverlayFrame() {
  let active: { id: string; host: WebContents; published: boolean; finish: () => void } | null = null;

  function clear(id = active?.id): void {
    if (!active || active.id !== id) return;
    const capture = active;
    active = null;
    capture.finish();
    if (capture.published && !capture.host.isDestroyed()) {
      capture.host.send(CHANNELS.browser.overlayFrame, null);
    }
  }

  return {
    async prepare(host: WebContents, contents: WebContents, tabId: string, url: string, isCurrent: () => boolean) {
      clear();
      const id = randomUUID();
      await new Promise<void>((resolve) => {
        let settled = false;
        const timer = setTimeout(finish, FRAME_DEADLINE_MS);
        function finish() {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
        const capture = { id, host, published: false, finish };
        active = capture;
        void (async () => {
          const image = await contents.capturePage();
          if (settled || !isCurrent() || host.isDestroyed() || image.isEmpty()) {
            finish();
            return;
          }
          const { width, height } = image.getSize();
          const scale = MAX_FRAME_EDGE / Math.max(width, height);
          const frame = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image;
          const payload: BrowserOverlayFrame = { id, tabId, url, src: frame.toDataURL() };
          host.send(CHANNELS.browser.overlayFrame, payload);
          capture.published = true;
        })().catch(finish);
      });
    },
    ready(host: WebContents, id: string) {
      if (active?.host === host && active.id === id && active.published) active.finish();
    },
    endPreparation() {
      active?.finish();
      return active?.id;
    },
    clear,
  };
}
