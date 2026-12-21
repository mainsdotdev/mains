import type { BrowserOverlayFrame } from "../../../../shared/browser-overlay-frame";
import { useContext, useEffect, useRef, useState } from "react";
import { PaneChromeContext } from "@/components/layout/split/context";
import { Button } from "@/components/ui";
import { browserPanelBounds, mountAfterSplitMotion } from "../lib/browser-panel-bounds";

// BrowserPanel owns navigation and subscriptions for the entire split.
// Each additional live view only reports the viewport below its toolbar.
export function SideBrowser({ ownerKey, tabId, onActivate }: {
  ownerKey: string; tabId: string; onActivate(): void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<BrowserOverlayFrame | null>(null);
  useEffect(() => window.api?.browser?.onOverlayFrame?.(next => {
    if (!next || next.tabId === tabId) setFrame(next);
  }), [tabId]);
  const position = useContext(PaneChromeContext)?.position;
  useEffect(() => {
    const node = viewport.current;
    const api = window.api?.browser;
    if (!node || !api?.setSideBounds) return;
    return mountAfterSplitMotion(node, () => {
      const pane = node.closest("[data-split-pane]");
      const sync = () => {
        const rect = node.getBoundingClientRect();
        if (rect.width && rect.height) void api.setSideBounds(ownerKey, tabId, browserPanelBounds(rect));
      };
      sync();
      const observer = new ResizeObserver(sync);
      observer.observe(node);
      const events = ["transitionend", "transitioncancel", "animationend", "animationcancel"];
      const settled = (event: Event) => { if (event.target === pane) sync(); };
      events.forEach(name => pane?.addEventListener(name, settled));
      window.addEventListener("resize", sync);
      return () => {
        observer.disconnect();
        events.forEach(name => pane?.removeEventListener(name, settled));
        window.removeEventListener("resize", sync);
        void api.setSideBounds(ownerKey, tabId, null);
      };
    });
  }, [ownerKey, tabId, position]);

  return <div ref={viewport} className="relative min-h-0 flex-1">
    <Button variant="bare" className="size-full text-s text-primary-500" onClick={onActivate}>
      Search the web or enter an address
    </Button>
    {frame && <img alt="" aria-hidden src={frame.src} key={frame.id}
      className="pointer-events-none absolute inset-0 size-full select-none object-fill"
      onLoad={() => requestAnimationFrame(() => requestAnimationFrame(() => {
        void window.api.browser.overlayFrameReady(frame.id);
      }))}
      onError={() => { void window.api.browser.overlayFrameReady(frame.id); }} />}
  </div>;
}
