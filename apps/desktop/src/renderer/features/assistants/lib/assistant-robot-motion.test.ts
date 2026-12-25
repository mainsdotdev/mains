// @vitest-environment jsdom
import { ASSISTANT_AVATAR_SHAPES_BY_FAMILY } from "@mains/contracts/assistants";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRobotPlayer, trackingFactor } from "./assistant-robot-player";
import { ROBOT_GESTURE_MS, robotRestingPose, sampleRobotGesture, type RobotGesture } from "./assistant-robot-motion";
import type { RobotPose } from "./assistant-robot-renderer";
import { robotContactMap } from "./assistant-robot-lighting";
import { createRobotModel } from "./assistant-robot-models";

describe("Mate expressions", () => {
  it("leads with the eyes and settles into a distinct still pose for each state", () => {
    const early = sampleRobotGesture("think", 80, "metal-silver")!;
    expect(early.lookX).toBeGreaterThan(.35);
    expect(early.yaw).toBe(0);
    expect(sampleRobotGesture("think", 455, "metal-silver")!.yaw).toBeGreaterThan(.2);
    expect(robotRestingPose("waiting").open).toBeGreaterThan(.6);
    expect(robotRestingPose("failed").lookY).toBeLessThan(-.4);
    expect(robotRestingPose("replying").lookY).toBeLessThan(0);
  });

  it("alternates the two developer keys and fires other tools only on their own cues", () => {
    expect(sampleRobotGesture("reply", 185, "specialist-developer")).toMatchObject({ accent: 1, secondaryAccent: 0 });
    expect(sampleRobotGesture("reply", 358, "specialist-developer")).toMatchObject({ accent: 0, secondaryAccent: 1 });
    expect(sampleRobotGesture("think", 185, "specialist-developer")).toMatchObject({ accent: 0, secondaryAccent: 0 });
    expect(sampleRobotGesture("think", 500, "specialist-research")!.accent).toBe(1);
    expect(sampleRobotGesture("reply", 500, "specialist-research")!.accent).toBe(0);
    expect(sampleRobotGesture("nod", 287, "specialist-photo")!.accent).toBe(1);
    expect(sampleRobotGesture("nod", 530, "specialist-photo")!.accent).toBe(0);
    expect(sampleRobotGesture("greet", 287, "specialist-photo")!.accent).toBe(0);
    expect(sampleRobotGesture("greet", 365, "specialist-travel")!.accent).toBeLessThan(0);
  });

  it("keeps every model's expressions finite and releases all moving props", () => {
    for (const shape of ASSISTANT_AVATAR_SHAPES_BY_FAMILY.robot) {
      for (const kind of Object.keys(ROBOT_GESTURE_MS) as RobotGesture[]) {
        const length = ROBOT_GESTURE_MS[kind];
        for (let t = 0; t < length; t += 46) {
          const pose = sampleRobotGesture(kind, t, shape)!;
          if (Object.values(pose).some(v => !Number.isFinite(v) || Math.abs(v) > 1)) throw new Error(`${shape} ${kind} at ${t}`);
        }
        const end = sampleRobotGesture(kind, length - .1, shape)!;
        expect(Math.abs(end.accent) + Math.abs(end.secondaryAccent)).toBeLessThan(.001);
        expect(sampleRobotGesture(kind, length, shape)).toBeUndefined();
      }
    }
  });

  it("bakes contact depth from the fixed shell, leaving eyes and animated props free", () => {
    const model = createRobotModel("specialist-developer");
    const depth = robotContactMap(model);
    expect(depth.some(value => value > 128)).toBe(true);
    expect(depth[0]).toBe(0);
    expect(robotContactMap(model.filter(part => part.gesture || part.motion !== "fixed")).some(Boolean)).toBe(false);
    expect(model.some(part => part.gesture?.secondary)).toBe(true);
  });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function playback() {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { value: 32 });
  const draw = vi.fn<(pose: RobotPose) => void>();
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  const player = createRobotPlayer(canvas, "specialist-photo", draw);
  function advance(ms = 0) {
    vi.advanceTimersByTime(ms);
    const next = frame;
    frame = undefined;
    next?.(performance.now());
    return draw.mock.lastCall?.[0];
  }
  return { player, draw, advance, scheduled: () => !!frame };
}

describe("shared Mate player", () => {
  const base = { visible: true, reduced: false } as const;

  it("tracks at the same speed at 60 and 120 Hz", () => {
    const remaining = (hz: number) => (1 - trackingFactor(1000 / hz)) ** (hz / 5);
    expect(remaining(60)).toBeCloseTo(remaining(120), 10);
  });

  it("blends abrupt changes and nods only once on a live completion", () => {
    const { player, advance, scheduled } = playback();
    player.update({ ...base, state: "replying" });
    advance();
    const writing = advance(300);
    player.update({ ...base, state: "done" });
    expect(advance()).toEqual(writing);
    expect(advance(287)).toMatchObject({ accent: 1, mini: true });
    player.update({ ...base, state: "done" });
    expect(advance(300)?.accent).toBe(0);
    advance(700);
    expect(scheduled()).toBe(false);
    player.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels queued work on hide and skips results completed offscreen", () => {
    const { player, advance, draw, scheduled } = playback();
    player.update({ ...base, state: "thinking" });
    advance();
    expect(scheduled()).toBe(true);
    player.update({ ...base, state: "thinking", visible: false });
    player.update({ ...base, state: "done", visible: false });
    advance(900);
    expect(draw).toHaveBeenCalledTimes(1);
    player.update({ ...base, state: "done" });
    expect(advance()?.accent).toBe(0);
    expect(scheduled()).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    player.dispose();
  });

  it("hands a moving preview to the user's drag without snapping to the home pose", () => {
    const { player, advance } = playback();
    player.update({ ...base, state: "idle", selection: 1 });
    advance();
    const greeting = advance(570)!;
    player.drag(0, 0, true);
    expect(advance()!.yaw).toBeCloseTo(greeting.yaw);
    player.drag(24, 0, true);
    advance(160);
    player.drag(0, 0, false);
    expect(advance(700)!.yaw).toBeCloseTo(.28 + 24 * .027);
    player.dispose();
  });

  it("respects reduced motion without disabling manual rotation or a readable waiting pose", () => {
    const { player, advance, scheduled } = playback();
    player.update({ ...base, state: "waiting", reduced: true });
    const pose = advance()!;
    expect(pose.open).toBeGreaterThan(.6);
    player.look(.9, .9, true);
    expect(scheduled()).toBe(false);
    player.rotate(.24, 0);
    expect(advance()!.yaw).toBeCloseTo(pose.yaw + .24);
    expect(scheduled()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    player.dispose();
  });
});
