// Swift owns visibility, accessibility and gestures. The same player as the
// desktop canvas owns timing, expressions and the render loop.
const canvas = document.querySelector("canvas");
const shapes = new Set(MainsRobot.catalogue.styles.flatMap(style => style.presets.map(preset => preset.id)));
let robot, player, shape, playback;
let rendered = false;

function publishFrame(ready) {
  rendered = ready;
  window.webkit?.messageHandlers.robot?.postMessage({ shape, rendered });
}

function release() {
  player?.dispose();
  robot?.dispose();
  player = robot = undefined;
  rendered = false;
}

function sync() {
  try {
    if (!player && playback.visible) {
      robot = MainsRobot.createRobotRenderer(canvas, shape);
      if (!robot) return "unavailable";
      player = MainsRobot.createRobotPlayer(canvas, shape, pose => {
        robot.draw(pose);
        if (!rendered) publishFrame(true);
      });
    }
    player?.update(playback);
    return rendered ? "ready" : "pending";
  } catch {
    release();
    return "unavailable";
  }
}

window.showRobot = (selectedShape, visible, reduced, ambient = true, selection = 0, motion = "idle") => {
  if (!shapes.has(selectedShape)) return "unavailable";
  if (shape !== selectedShape) {
    release();
    shape = selectedShape;
  }
  const welcome = motion === "greeting";
  playback = { visible, reduced, ambient, selection, welcome, state: welcome ? "idle" : motion };
  return sync();
};

window.rotateRobot = direction => player?.rotate(direction * .24, 0);

window.dragRobot = (selectedShape, dx, dy, held) => {
  if (selectedShape === shape && playback?.visible) player?.drag(dx, dy, held);
};

canvas.addEventListener("webglcontextlost", event => {
  event.preventDefault();
  release();
  publishFrame(false);
});
canvas.addEventListener("webglcontextrestored", () => {
  if (playback && sync() === "unavailable") publishFrame(false);
});
