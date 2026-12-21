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

// A native view paints above the app and cannot inherit the split's scale or
// translation. Measure and mount it only once the pane has its final bounds.
export function mountAfterSplitMotion(viewport: HTMLElement, mount: () => () => void) {
  const pane = viewport.closest("[data-split-pane]");
  if (!pane) return mount();
  const stage = pane.closest(".split-stage");
  let disposed = false;
  let unmount: (() => void) | undefined;
  let frame: number | undefined;

  function check() {
    const motion = [...(pane?.getAnimations?.() ?? []), ...(stage?.getAnimations?.() ?? [])]
      .filter(animation => animation.pending || animation.playState === "running");
    if (!motion.length) {
      unmount = mount();
      return;
    }
    // A resize can replace the entrance transition. Check again after layout
    // has caught up, including when a transition was cancelled.
    void Promise.allSettled(motion.map(animation => animation.finished)).then(() => {
      if (!disposed) frame = requestAnimationFrame(check);
    });
  }
  check();
  return () => {
    disposed = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    unmount?.();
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
