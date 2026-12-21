import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { animateGenie } from "./genie";
import { hidePane } from "./layout";
import type { SplitController } from "./use-split-layout";

interface Snapshot {
  scope: string;
  key: string;
  image: HTMLImageElement;
}

async function capture(node: HTMLElement) {
  const { x, y, width, height } = node.getBoundingClientRect();
  const result = await window.api.app.capturePane({ x, y, width, height });
  if (!result.success || !result.data) return;
  const image = new Image();
  image.src = result.data;
  await image.decode();
  return image;
}

export function usePaneGenie(stage: RefObject<HTMLDivElement | null>, controller: SplitController) {
  const { active, layout, preview, setLayout } = controller;
  const scope = JSON.stringify([controller.owner, preview.ownerKey]);
  const [request, setRequest] = useState<{ scope: string; key: string; node: HTMLElement; hide(): void }>();
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [motion, setMotion] = useState<Snapshot & { from?: DOMRect }>();
  const canvas = useRef<HTMLCanvasElement>(null);
  // Wait for the native browser's last frame to be painted inside the DOM
  // before taking the pane picture. Keep it there during the return flight.
  const suppress = active && preview.isOpen && !!(request || motion);
  const ready = useSuppressBrowserView(suppress, suppress);

  // Reconcile every way of restoring a pane (tile, group menu or New).
  // A closed pane or a different preview tab must never reuse a stale frame.
  const exists = (shot: Snapshot) => shot.scope === scope && layout.panes.some(item => item.key === shot.key);
  if (request && (request.scope !== scope || !active || !layout.recent.includes(request.key) || layout.recent.length < 2)) {
    setRequest(undefined);
  }
  const restoring = motion && !motion.from;
  if (motion && (!active || !exists(motion) || restoring !== layout.recent.includes(motion.key))) {
    setMotion(undefined);
  }
  if (snapshots.some(shot => !exists(shot) || layout.recent.includes(shot.key))) {
    const returning = snapshots.find(shot => exists(shot) && layout.recent.includes(shot.key));
    if (active && returning && !reducedMotion()) setMotion(returning);
    setSnapshots(snapshots.filter(shot => exists(shot) && !layout.recent.includes(shot.key)));
  }

  function minimize(key: string, button: HTMLElement) {
    function hide() {
      setLayout(current => hidePane(current, key));
    }
    const node = button.closest<HTMLElement>("[data-split-pane]");
    if (!node || !window.api?.app?.capturePane) return hide();
    setRequest({ scope, key, node, hide });
  }

  useLayoutEffect(() => {
    if (!request || !ready) return;
    const { key, node, hide } = request;
    let cancelled = false;
    // A lost compositor frame should never block the minimize action.
    const timeout = window.setTimeout(finish, 450);
    function finish(image?: HTMLImageElement) {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timeout);
      setRequest(undefined);
      if (!node.isConnected) return;
      if (image) {
        const shot = { scope, key, image };
        setSnapshots(current => [...current, shot]);
        if (!reducedMotion()) setMotion({ ...shot, from: node.getBoundingClientRect() });
      }
      hide();
    }
    void capture(node).then(finish, () => finish());
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [request, ready, scope]);

  useLayoutEffect(() => {
    const root = stage.current;
    if (!motion || !root || !canvas.current) return;
    const finish = () => setMotion(undefined);
    const { key, image, from } = motion;
    const target = Array.from(root.querySelectorAll<HTMLElement>("[data-minimized-pane]"))
      .find(el => el.dataset.minimizedPane === key);
    const host = Array.from(root.querySelectorAll<HTMLElement>("[data-split-pane]"))
      .find(el => el.dataset.splitPane === key);
    if (!target) return finish();
    target.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
    const tile = target.getBoundingClientRect();
    // offset* ignores the ordinary entrance transform on a newly visible pane.
    const rect = root.getBoundingClientRect();
    const pane = from ?? (host && new DOMRect(rect.x + host.offsetLeft, rect.y + host.offsetTop, host.offsetWidth, host.offsetHeight));
    if (!pane || !pane.width || !pane.height || !tile.width || tile.bottom > pane.top) return finish();
    const cancel = animateGenie(canvas.current, { image, pane, tile, restore: !from }, finish);
    window.addEventListener("resize", finish);
    return () => {
      cancel?.();
      window.removeEventListener("resize", finish);
    };
  }, [motion, stage]);

  return { minimize, snapshots, canvas, motion };
}

function reducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
