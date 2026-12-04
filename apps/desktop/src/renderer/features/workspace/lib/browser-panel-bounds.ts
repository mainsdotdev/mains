export interface BrowserViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function browserPanelBounds(rect: BrowserViewportRect) {
  return {
    x: Math.max(0, Math.round(rect.left)),
    y: Math.max(0, Math.round(rect.top)),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

export function followBrowserPanelOpening(viewport: HTMLElement, syncBounds: () => void) {
  const panel = viewport.closest("[data-preview-panel]") ?? viewport.closest("[data-browser-panel]");
  const transition = panel?.getAnimations?.().find((animation) =>
    "transitionProperty" in animation && animation.transitionProperty === "transform");
  if (!transition) return undefined;

  // A CSS transform moves the DOM without notifying the viewport's ResizeObserver.
  const syncFrame = () => {
    syncBounds();
    if (transition.pending || transition.playState === "running") frame = requestAnimationFrame(syncFrame);
  };
  let frame = requestAnimationFrame(syncFrame);
  return () => cancelAnimationFrame(frame);
}
