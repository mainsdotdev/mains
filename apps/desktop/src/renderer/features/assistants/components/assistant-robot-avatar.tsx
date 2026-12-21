import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { AssistantRobotShape } from "@mains/contracts/assistants";
import { Check } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { avatarDescription, isAvatarWorking, type AssistantAvatarState } from "../lib/assistant-avatar-activity";
import { createRobotPlayer } from "../lib/assistant-robot-player";
import { ROBOT_PRESETS } from "../lib/assistant-robot-presets";

// Front views use the same meshes as the live preview, with larger eyes for lists.
const thumbnails = import.meta.glob<string>("../assets/robots/*.webp", {
  eager: true, import: "default", query: "?no-inline",
});

export function robotThumbnail(shape: AssistantRobotShape) {
  return thumbnails[`../assets/robots/${shape}.webp`];
}

function RobotStatus({ state }: { state: AssistantAvatarState }) {
  if (state === "idle") return null;
  return <span key={state} aria-hidden="true" className="assistant-robot-status" data-status={state}>
    {state === "waiting" ? "?" : state === "failed" ? "!" : state === "done" ? <Check /> : null}
  </span>;
}

export function AssistantRobotAvatar({ shape, working, state = working ? "thinking" : "idle", className }: {
  shape: AssistantRobotShape; working?: boolean; state?: AssistantAvatarState; className?: string;
}) {
  return <span aria-hidden="true" data-avatar-shape={shape} data-avatar-family="robot" data-working={isAvatarWorking(state)}
    data-avatar-state={state} className={cn("assistant-robot-avatar relative inline-flex shrink-0", className)}>
    <img src={robotThumbnail(shape)} alt="" draggable={false} className="size-full object-contain" />
    <RobotStatus state={state} />
  </span>;
}

export function AssistantRobotPreview({ shape, state = "idle", presentation = "interactive", className }: {
  shape: AssistantRobotShape; state?: AssistantAvatarState; presentation?: "interactive" | "picker" | "welcome" | "status" | "header"; className?: string;
}) {
  const interactive = presentation === "interactive" || presentation === "picker";
  const root = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<ReturnType<typeof createRobotPlayer> | null>(null);
  const activity = useRef(state);
  const sync = useRef<() => void>(() => undefined);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => {
    activity.current = state;
    sync.current();
  }, [state]);

  useEffect(() => {
    const element = root.current;
    const surface = canvas.current;
    if (!element || !surface) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let scene: ReturnType<typeof import("../lib/assistant-robot-renderer").createRobotRenderer> = null;
    let disposed = false;
    let lostContext = false;
    let visible = typeof IntersectionObserver === "undefined";

    const update = () => player.current?.update({
      state: activity.current, visible, reduced: motion.matches,
      selection: presentation === "picker" ? 1 : 0, welcome: presentation === "welcome",
    });
    function releaseScene() {
      const held = drag.current;
      if (held && element?.hasPointerCapture(held.id)) element.releasePointerCapture(held.id);
      drag.current = null;
      player.current?.dispose();
      player.current = null;
      scene?.dispose();
      scene = null;
      if (element) {
        delete element.dataset.dragging;
        delete element.dataset.robotRendered;
        element.removeAttribute("tabindex");
      }
    }
    async function load() {
      try {
        const { createRobotRenderer } = await import("../lib/assistant-robot-renderer");
        if (disposed || !visible || lostContext || !surface || !element || scene) return;
        const renderer = createRobotRenderer(surface, shape);
        if (!renderer) return;
        scene = renderer;
        player.current = createRobotPlayer(surface, shape, pose => {
          renderer.draw(pose);
          if (!element.dataset.robotRendered) {
            element.dataset.robotRendered = "true";
            if (interactive) element.tabIndex = 0;
          }
        });
        update();
      } catch {
        // Keep the compact image and activity marker if WebGL is unavailable.
        if (!disposed) releaseScene();
      }
    }

    const intersection = typeof IntersectionObserver === "undefined" ? undefined
      : new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        if (visible && !scene) void load();
        else update();
      });
    intersection?.observe(element);
    motion.addEventListener("change", update);
    function lost(event: Event) {
      event.preventDefault();
      lostContext = true;
      releaseScene();
    }
    function restored() {
      lostContext = false;
      if (visible) void load();
    }
    surface.addEventListener("webglcontextlost", lost);
    surface.addEventListener("webglcontextrestored", restored);
    sync.current = update;
    if (visible) void load();
    return () => {
      disposed = true;
      intersection?.disconnect();
      motion.removeEventListener("change", update);
      surface.removeEventListener("webglcontextlost", lost);
      surface.removeEventListener("webglcontextrestored", restored);
      releaseScene();
      sync.current = () => undefined;
    };
  }, [shape, interactive, presentation]);

  function press(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || drag.current || !event.currentTarget.dataset.robotRendered) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = "true";
    player.current?.drag(0, 0, true);
  }

  function move(event: PointerEvent<HTMLSpanElement>) {
    const active = drag.current;
    if (active) {
      if (event.pointerId !== active.id) return;
      player.current?.drag(event.clientX - active.x, event.clientY - active.y, true);
      active.x = event.clientX;
      active.y = event.clientY;
    } else if (event.pointerType !== "touch") {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      player.current?.look((event.clientX - bounds.left) / bounds.width * 2 - 1,
        1 - (event.clientY - bounds.top) / bounds.height * 2, true);
    }
  }

  function release(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    player.current?.drag(0, 0, false);
  }

  function key(event: KeyboardEvent<HTMLSpanElement>) {
    switch (event.key) {
      case "ArrowLeft": player.current?.rotate(-.24, 0); break;
      case "ArrowRight": player.current?.rotate(.24, 0); break;
      case "ArrowUp": player.current?.rotate(0, -.16); break;
      case "ArrowDown": player.current?.rotate(0, .16); break;
      case "Home": player.current?.reset(); break;
      default: return;
    }
    event.preventDefault();
  }

  return <span ref={root} role={interactive ? "group" : undefined} aria-hidden={!interactive || undefined}
    aria-label={interactive ? `${ROBOT_PRESETS[shape].label} robot preview` : undefined}
    data-avatar-family="robot" data-avatar-shape={shape} data-working={isAvatarWorking(state)}
    data-avatar-state={state} data-avatar-interactive={interactive || undefined}
    aria-description={interactive ? [avatarDescription[state], "Drag or use the arrow keys to rotate. Press Home to reset the view."].filter(Boolean).join(". ") : undefined}
    className={cn("assistant-robot-preview relative inline-flex shrink-0 rounded-2xl outline-accent focus-visible:outline-2", className)}
    onPointerDown={interactive ? press : undefined} onPointerMove={move} onPointerLeave={() => player.current?.look(0, 0, false)}
    onPointerUp={interactive ? release : undefined} onPointerCancel={release} onLostPointerCapture={release}
    onKeyDown={interactive ? key : undefined}>
    <img src={robotThumbnail(shape)} alt="" draggable={false} className="assistant-robot-preview__fallback size-full object-contain" />
    <canvas ref={canvas} aria-hidden="true" className="assistant-robot-preview__canvas absolute inset-0 size-full" />
    {presentation !== "picker" && <RobotStatus state={state} />}
  </span>;
}
