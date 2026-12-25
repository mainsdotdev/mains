import type { AssistantRobotShape } from "@mains/contracts/assistants";
import type { AssistantAvatarState } from "./assistant-avatar-activity";

export const ROBOT_GESTURE_MS = {
  blink: 208, glance: 1120, think: 1500, reply: 1520, ask: 810, nod: 1120, dip: 865, greet: 1460,
} as const;
export type RobotGesture = keyof typeof ROBOT_GESTURE_MS;
export type RobotState = AssistantAvatarState | "creating";

const ENTRY_GESTURES: Partial<Record<RobotState, RobotGesture>> = {
  thinking: "think", replying: "reply", waiting: "ask", done: "nod", failed: "dip",
};

export function robotEntryGesture(state: RobotState) {
  return ENTRY_GESTURES[state];
}

export function nextRobotAmbientGesture(state: RobotState, tick: number, welcoming = false) {
  if (state === "thinking") return { delay: 5200 + Math.random() * 2400, gesture: "think" as const };
  if (state === "replying") return { delay: 3000 + Math.random() * 1400, gesture: "reply" as const };
  const lively = welcoming && state === "idle";
  const glance = state === "idle" && (lively ? tick % 2 === 0 : tick % 3 === 2);
  return {
    delay: lively ? 4600 + Math.random() * 2500 : 7800 + Math.random() * 4200,
    gesture: glance ? "glance" as const : "blink" as const,
  };
}

// All values are offsets from the user's orientation. A gesture ends in a
// stable pose so neither client needs to keep rendering between movements.
export const NEUTRAL = {
  yaw: 0, pitch: 0, roll: 0, lookX: 0, lookY: 0, blink: 0, open: 0, focus: 0, accent: 0, secondaryAccent: 0,
};
export type RobotExpression = typeof NEUTRAL;

export function robotRestingPose(state: RobotState): RobotExpression {
  switch (state) {
    case "thinking": return { ...NEUTRAL, yaw: .048, pitch: -.032, roll: .029, lookX: .21, lookY: .17, focus: .60 };
    case "replying": return { ...NEUTRAL, yaw: -.085, pitch: .078, roll: .043, lookY: -.28, focus: .16 };
    case "waiting": return { ...NEUTRAL, yaw: -.246, pitch: -.111, roll: -.102, lookX: -.04, lookY: .09, open: .69 };
    case "failed": return { ...NEUTRAL, yaw: -.12, pitch: .075, roll: .066, lookY: -.49, focus: .31 };
    default: return NEUTRAL;
  }
}

export function smooth(t: number, start: number, end: number) {
  const u = Math.max(0, Math.min(1, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

function pulse(t: number, start: number, peak: number, end: number) {
  return smooth(t, start, peak) * (1 - smooth(t, peak, end));
}

function blink(t: number) {
  return smooth(t, 0, 65) * (1 - smooth(t, 85, ROBOT_GESTURE_MS.blink));
}

function settle(t: number, start: number, duration: number) {
  const u = Math.max(0, t - start) / (duration * .16);
  return 1 - (1 + u) * Math.exp(-u);
}

// Action props fire only during the corresponding interaction. Loose props
// follow the case with a small delay, even when the eyes have already settled.
function accessory(shape: AssistantRobotShape, gesture: RobotGesture, t: number) {
  switch (shape) {
    case "specialist-photo": return gesture === "nod" ? pulse(t, 167, 287, 470) : 0;
    case "specialist-projects": return gesture === "nod" ? pulse(t, 186, 325, 650) : 0;
    case "specialist-research": return gesture === "think" ? smooth(t, 169, 460) - smooth(t, 780, 1250) : 0;
    case "specialist-finance":
    case "specialist-law": return gesture === "think" ? .93 * pulse(t, 223, 624, 1070) : 0;
    case "specialist-sports": return gesture === "greet" ? pulse(t, 161, 466, 763) : 0;
    case "specialist-music":
      return gesture === "think" ? -.85 * pulse(t, 83, 408, 740) + .85 * pulse(t, 408, 740, 1100)
        - .28 * pulse(t, 740, 1100, 1450) : 0;
    case "specialist-writer":
    case "specialist-language":
      return gesture === "reply" ? pulse(t, 117, 411, 698) - .65 * pulse(t, 445, 844, 1205) : 0;
    case "specialist-travel": {
      const duration = ROBOT_GESTURE_MS[gesture];
      return gesture === "blink" || gesture === "dip" ? 0 : (gesture === "greet" ? 1 : .38)
        * Math.sin((t - 117) * .014) * pulse(t, 117, 368, duration);
    }
    case "specialist-beach-palm":
    case "specialist-design":
    case "specialist-cloud":
    case "specialist-kitchen":
    case "specialist-garden":
      if (gesture === "greet") return pulse(t, 161, 466, 763) - .36 * pulse(t, 466, 762, 1030) + .16 * pulse(t, 762, 1031, 1290);
      return gesture === "think" ? .78 * pulse(t, 223, 624, 1070) : 0;
    default: return 0;
  }
}

export function sampleRobotGesture(gesture: RobotGesture, elapsed: number, shape: AssistantRobotShape,
  direction = 1): RobotExpression | undefined {
  if (elapsed >= ROBOT_GESTURE_MS[gesture]) return undefined;
  const t = Math.max(0, elapsed);
  const pose = { ...NEUTRAL, accent: accessory(shape, gesture, t) };
  switch (gesture) {
    case "blink":
      pose.blink = blink(t);
      break;
    case "glance": {
      const look = pulse(t, 164, 401, 877);
      pose.lookX = direction * .72 * look;
      pose.lookY = .12 * look;
      pose.roll = direction * .039 * pulse(t, 258, 546, 916);
      pose.blink = blink(t - 910);
      break;
    }
    case "ask": {
      const eyes = settle(t, 0, 156);
      const head = settle(t, 70, 360);
      const tilt = pulse(t, 68, 308, 710);
      pose.yaw = -.246 * head - .018 * tilt;
      pose.pitch = -.111 * head - .025 * tilt;
      pose.lookX = -.58 * eyes + .54 * head;
      pose.lookY = .41 * eyes - .32 * head;
      pose.roll = -.102 * head - .067 * tilt;
      pose.open = .69 * eyes + .16 * tilt;
      break;
    }
    case "think": {
      const look = smooth(t, 12, 155) - .76 * smooth(t, 725, 1045);
      const turn = settle(t, 87, 360) - .78 * settle(t, 826, 520);
      pose.yaw = .218 * turn;
      pose.pitch = -.147 * turn;
      pose.roll = .134 * turn;
      pose.lookX = .88 * look;
      pose.lookY = .715 * look;
      pose.focus = .6 * smooth(t, 155, 370);
      pose.blink = blink(t - 774) * .87;
      break;
    }
    case "reply": {
      const start = settle(t, 70, 320);
      pose.lookX = -.82 * settle(t, 0, 157) + 1.48 * smooth(t, 180, 572) - 1.38 * smooth(t, 614, 750)
        + 1.22 * smooth(t, 790, 1160) - .5 * smooth(t, 1220, 1510);
      pose.lookY = -.65 * settle(t, 0, 180) + .37 * smooth(t, 1200, 1520);
      pose.yaw = .069 * (-pulse(t, 115, 288, 533) + pulse(t, 288, 610, 832)
        - pulse(t, 610, 850, 1150) + .8 * pulse(t, 850, 1160, 1480)) - .085 * start;
      pose.roll = .043 * start;
      pose.pitch = .078 * start;
      pose.focus = .16 * start;
      if (shape === "specialist-developer") {
        pose.accent = pulse(t, 82, 185, 311) + pulse(t, 440, 534, 666) + pulse(t, 918, 1005, 1144);
        pose.secondaryAccent = pulse(t, 228, 358, 489) + pulse(t, 653, 752, 903);
      }
      break;
    }
    case "nod": {
      const turn = settle(t, 0, 220) - settle(t, 604, 424);
      pose.yaw = -.149 * turn;
      pose.pitch = -.067 * pulse(t, 0, 92, 213) + .242 * pulse(t, 90, 300, 560) - .047 * pulse(t, 357, 590, 875);
      pose.lookY = .32 * turn;
      pose.blink = blink(t - 217) * .97;
      pose.open = .57 * pulse(t, 328, 605, 1120);
      break;
    }
    case "dip": {
      const turn = settle(t, 60, 415);
      pose.yaw = -.12 * turn;
      pose.pitch = .075 * turn + .091 * pulse(t, 98, 366, 865);
      pose.roll = .066 * turn;
      pose.lookY = -.9 * smooth(t, 0, 171) + .41 * smooth(t, 481, 883);
      pose.focus = .31 * turn;
      break;
    }
    case "greet": {
      const turn = settle(t, 65, 430) - settle(t, 728, 568);
      pose.yaw = -.34 * turn;
      pose.pitch = .177 * pulse(t, 237, 414, 667) - .069 * pulse(t, 433, 707, 1040);
      pose.lookX = -.50 * pulse(t, 0, 186, 450);
      pose.lookY = .50 * turn;
      pose.blink = .93 * blink(t - 319);
      pose.roll = .099 * turn;
      pose.open = .92 * pulse(t, 438, 635, 1297);
      break;
    }
  }
  return pose;
}

export function sampleWorkingPose(elapsed: number): RobotExpression {
  const t = elapsed / 1000;
  const ease = smooth(elapsed, 0, 350);
  return {
    ...NEUTRAL,
    yaw: .19 * Math.sin(2.6 * t) * ease,
    pitch: -.08 * Math.sin(3.4 * t) * ease,
    roll: .07 * Math.sin(2.6 * t + .5) * ease,
    lookX: .62 * Math.sin(1.9 * t) * ease,
    blink: blink((elapsed + 2500) % 3200),
  };
}
