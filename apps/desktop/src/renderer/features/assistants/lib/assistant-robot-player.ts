import type { AssistantRobotShape } from "@mains/contracts/assistants";
import {
  NEUTRAL, nextRobotAmbientGesture, robotEntryGesture, robotRestingPose, sampleRobotGesture, sampleWorkingPose, smooth,
  type RobotExpression, type RobotGesture, type RobotState,
} from "./assistant-robot-motion";
import type { RobotPose } from "./assistant-robot-renderer";

const HOME = { yaw: .28, pitch: .14, lookX: 0, lookY: 0 };
const expressionKeys = Object.keys(NEUTRAL) as Array<keyof RobotExpression>;

type Playback = {
  state: RobotState;
  visible: boolean;
  reduced: boolean;
  ambient?: boolean;
  welcome?: boolean;
  selection?: number;
};

export function trackingFactor(elapsedMs: number) {
  // Match the old 60 Hz response at any display refresh rate.
  return 1 - Math.exp(-elapsedMs / 67);
}

/** Shared by the React canvas and the iOS WebKit preview. There is no frame
 * loop at rest. The next blink or glance is a single, cancellable wake-up. */
export function createRobotPlayer(canvas: HTMLCanvasElement, shape: AssistantRobotShape, render: (pose: RobotPose) => void) {
  const target = { ...HOME };
  const view = { ...HOME };
  let options: Playback = { state: "idle", visible: false, reduced: false };
  let lastState: RobotState | undefined;
  let lastSelection = 0;
  let expression = NEUTRAL;
  let gesture: { kind: RobotGesture; start: number; direction: number } | undefined;
  let transition: { from: RobotExpression; start: number } | undefined;
  let frame: number | undefined;
  let lastFrame: number | undefined;
  let timer: number | undefined;
  let tick = 0;
  let creatingSince: number | undefined;
  let following = false;
  let dragging = false;
  let disposed = false;

  const active = () => !disposed && options.visible && !document.hidden;
  function clearTimer() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  }

  function interrupt() {
    clearTimer();
    gesture = undefined;
    transition = undefined;
  }

  function takeControl() {
    clearTimer();
    if (gesture) {
      transition = { from: expression, start: performance.now() };
      gesture = undefined;
    }
  }

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = lastFrame = creatingSince = undefined;
    interrupt();
    following = dragging = false;
    view.lookX = view.lookY = target.lookX = target.lookY = 0;
    // Never replay an outcome that happened while hidden.
    if (lastState !== undefined) lastState = options.state;
  }

  function request() {
    if (!active()) return stop();
    if (frame === undefined) frame = requestAnimationFrame(draw);
  }

  function start(kind: RobotGesture, now: number) {
    gesture = { kind, start: now, direction: Math.random() < .5 ? -1 : 1 };
  }

  function scheduleAmbient() {
    if (timer !== undefined || options.ambient === false || options.state === "queued") return;
    const next = nextRobotAmbientGesture(options.state, tick, options.welcome || !!options.selection);
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!active() || options.reduced || following || dragging) return;
      tick++;
      if (next.gesture === "think" || next.gesture === "reply") transition = { from: expression, start: performance.now() };
      start(next.gesture, performance.now());
      request();
    }, next.delay);
  }

  function draw(now: number) {
    frame = undefined;
    if (!active()) return stop();
    const width = canvas.clientWidth;
    const size = Math.round(width * Math.min(window.devicePixelRatio || 1, 2.5));
    if (!size) return;
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;

    const { state, reduced, selection = 0 } = options;
    const first = lastState === undefined;
    if (lastState !== state || lastSelection !== selection) {
      interrupt();
      tick = 0;
      creatingSince = undefined;
      const ended = state === "done" || state === "failed";
      const observed = lastState && ["queued", "thinking", "replying", "waiting"].includes(lastState);
      const greet = state === "idle" && (selection > 0 || (first && options.welcome));
      const entry = greet ? "greet" : ended && !observed ? undefined : robotEntryGesture(state);
      if (!reduced && !dragging) {
        if (!first) transition = { from: expression, start: now };
        if (entry) start(entry, now + (selection ? 125 : 0));
      }
      lastState = state;
      lastSelection = selection;
    }
    if (reduced) interrupt();
    if (following || options.ambient === false) clearTimer();

    const rest = robotRestingPose(state);
    const creating = state === "creating" && !reduced && !dragging;
    const sample = gesture && sampleRobotGesture(gesture.kind, now - gesture.start, shape, gesture.direction);
    if (!sample) gesture = undefined;
    if (creating) {
      creatingSince ??= now;
      expression = sampleWorkingPose(now - creatingSince);
    } else if (sample && gesture?.kind === "blink") {
      expression = { ...rest, blink: sample.blink };
    } else {
      expression = sample ?? rest;
    }
    if (transition) {
      const weight = smooth(now, transition.start, transition.start + 130);
      if (weight === 1) transition = undefined;
      else {
        expression = { ...expression };
        for (const key of expressionKeys) expression[key] = transition.from[key] * (1 - weight) + expression[key] * weight;
      }
    }

    const factor = reduced ? 1 : trackingFactor(lastFrame === undefined ? 1000 / 60 : Math.max(0, now - lastFrame));
    let moving = false;
    for (const key of ["yaw", "pitch", "lookX", "lookY"] as const) {
      const end = reduced && (key === "lookX" || key === "lookY") ? 0 : target[key];
      const diff = end - view[key];
      if (factor < 1 && Math.abs(diff) > .003) {
        view[key] += diff * factor;
        moving = true;
      } else view[key] = end;
    }
    const track = !reduced && (following || dragging);
    render({
      ...expression,
      yaw: view.yaw + expression.yaw, pitch: view.pitch + expression.pitch,
      lookX: view.lookX + (track ? 0 : expression.lookX), lookY: view.lookY + (track ? 0 : expression.lookY),
      mini: width <= 40,
    });
    if (moving || gesture || transition || creating) {
      lastFrame = now;
      request();
    } else {
      lastFrame = undefined;
      if (!reduced && !following && !dragging) scheduleAmbient();
    }
  }

  function rotate(yaw: number, pitch: number) {
    takeControl();
    target.yaw += yaw;
    target.pitch = Math.max(-.57, Math.min(.72, target.pitch + pitch));
    request();
  }

  const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(request);
  resize?.observe(canvas);
  document.addEventListener("visibilitychange", request);
  return {
    update(next: Playback) {
      if (next.selection !== options.selection && next.selection) {
        Object.assign(target, HOME);
        Object.assign(view, HOME);
        dragging = following = false;
      }
      if (next.reduced) {
        following = false;
        target.lookX = target.lookY = 0;
      }
      options = next;
      request();
    },
    look(x: number, y: number, inside: boolean) {
      if (options.reduced || !active()) return;
      following = inside;
      target.lookX = x;
      target.lookY = y;
      request();
    },
    drag(dx: number, dy: number, held: boolean) {
      dragging = held;
      following = false;
      target.lookX = held ? Math.max(-.6, Math.min(.6, dx * .044)) : 0;
      target.lookY = held ? Math.max(-.4, Math.min(.4, -dy * .036)) : 0;
      rotate(dx * .027, dy * .015);
    },
    rotate,
    reset() {
      takeControl();
      Object.assign(target, HOME);
      request();
    },
    dispose() {
      disposed = true;
      stop();
      resize?.disconnect();
      document.removeEventListener("visibilitychange", request);
    },
  };
}
