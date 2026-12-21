import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import type { BrowserOverlayFrame } from "../../../shared/browser-overlay-frame";

const FRAME_DEADLINE_MS = 220;
const MAX_FRAME_EDGE = 1600;

export interface VisiblePage {
  contents: WebContents;
  tabId: string;
  url: string;
  isCurrent(): boolean;
}

// All visible views share one suppression lease and deadline. Acknowledge
// each painted frame individually before hiding the native views together.
export function createBrowserOverlayFrame() {
  let active: {
    id: string; host: WebContents; published: boolean; waiting: Set<string>; finish(): void;
  } | null = null;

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
    async prepare(host: WebContents, pages: VisiblePage[]) {
      clear();
      await new Promise<void>((resolve) => {
        const waiting = new Set<string>();
        const timer = setTimeout(finish, FRAME_DEADLINE_MS);
        function finish() {
          waiting.clear();
          clearTimeout(timer);
          resolve();
        }
        const capture = { id: randomUUID(), host, waiting, published: false, finish };
        active = capture;
        for (const { contents, tabId, url, isCurrent } of pages) {
          const id = randomUUID();
          waiting.add(id);
          const skip = () => {
            if (waiting.delete(id) && !waiting.size) finish();
          };
          void (async () => {
            const image = await contents.capturePage();
            if (!waiting.has(id) || !isCurrent() || host.isDestroyed() || image.isEmpty()) return skip();
            const { width, height } = image.getSize();
            const scale = MAX_FRAME_EDGE / Math.max(width, height);
            const frame = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image;
            const payload: BrowserOverlayFrame = { id, tabId, url, src: frame.toDataURL() };
            host.send(CHANNELS.browser.overlayFrame, payload);
            capture.published = true;
          })().catch(skip);
        }
        if (!waiting.size) finish();
      });
    },
    ready(host: WebContents, id: string) {
      if (active?.host === host && active.waiting.delete(id) && !active.waiting.size) active.finish();
    },
    endPreparation() {
      active?.finish();
      return active?.id;
    },
    clear,
  };
}
