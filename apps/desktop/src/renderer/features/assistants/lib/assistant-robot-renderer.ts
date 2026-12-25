import type { AssistantRobotShape } from "@mains/contracts/assistants";
import { bindRobotDepth, fragmentSource, robotContactMap } from "./assistant-robot-lighting";
import { createRobotModel } from "./assistant-robot-models";
import type { RobotFinish, RobotPart } from "./assistant-robot-mesh";

const vertexSource = `
attribute vec3 aPosition;
attribute vec3 aNormal;

uniform vec3 uPosition;
uniform vec3 uOrbit;
uniform vec2 uPartRoll;
uniform vec2 uLook;
uniform vec2 uScale;

varying vec3 vNormal;
varying vec3 vSurface;
varying vec3 vLocal;

vec3 rotate(vec3 point, vec2 angles) {
  float s = sin(angles.x);
  float c = cos(angles.x);
  vec3 yaw = vec3(c * point.x + s * point.z, point.y, c * point.z - s * point.x);
  s = sin(angles.y);
  c = cos(angles.y);
  return vec3(yaw.x, c * yaw.y - s * yaw.z, s * yaw.y + c * yaw.z);
}

vec3 orient(vec3 point) {
  point = rotate(point, uOrbit.xy);
  float s = sin(uOrbit.z);
  float c = cos(uOrbit.z);
  return vec3(c * point.x - s * point.y, s * point.x + c * point.y, point.z);
}

void main() {
  vec3 point = aPosition;
  point.xy *= uScale;
  mat2 roll = mat2(uPartRoll.y, uPartRoll.x, -uPartRoll.x, uPartRoll.y);
  point.xy = roll * point.xy;
  point += uPosition + vec3(uLook, 0.0);
  vec3 view = orient(point);
  vNormal = orient(vec3(roll * aNormal.xy, aNormal.z));
  vSurface = point;
  vLocal = aPosition;
  gl_Position = vec4(view.xy * 0.99, -view.z * 0.30, 1.0 - view.z * 0.09);
}
`;

const finishes: Record<RobotFinish, number> = { matte: 0, metal: 1, glass: 2, light: 3, display: 4, iris: 5, pupil: 6 };
const materials = Object.entries(finishes).map(([name, id]) => `#define ${name.toUpperCase()} ${id}.0`).join("\n");
const contactMaps = new Map<AssistantRobotShape, Uint8Array>();

export type RobotPose = {
  yaw: number;
  pitch: number;
  roll?: number;
  lookX?: number;
  lookY?: number;
  blink?: number;
  focus?: number;
  accent?: number;
  secondaryAccent?: number;
  open?: number;
  mini?: boolean;
};

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Could not allocate robot shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  const error = gl.getShaderInfoLog(shader) ?? "Could not compile robot shader";
  gl.deleteShader(shader);
  throw new Error(error);
}

function createProgram(gl: WebGLRenderingContext) {
  const program = gl.createProgram();
  if (!program) throw new Error("Could not allocate robot program");
  const shaders: WebGLShader[] = [];
  try {
    shaders.push(compile(gl, gl.VERTEX_SHADER, vertexSource));
    shaders.push(compile(gl, gl.FRAGMENT_SHADER, materials + "\n" + fragmentSource));
    shaders.forEach(shader => gl.attachShader(program, shader));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "Could not link robot program");
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    shaders.forEach(shader => gl.deleteShader(shader));
  }
}

export function createRobotRenderer(canvas: HTMLCanvasElement, shape: AssistantRobotShape) {
  const context = canvas.getContext("webgl", { alpha: true, antialias: true });
  if (!context) return null;
  const gl = context;

  const program = createProgram(gl);
  const positionAttr = gl.getAttribLocation(program, "aPosition");
  const normalAttr = gl.getAttribLocation(program, "aNormal");
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const position = uniform("uPosition"), orbit = uniform("uOrbit"), partRoll = uniform("uPartRoll");
  const look = uniform("uLook"), scale = uniform("uScale"), color = uniform("uColor"), finish = uniform("uFinish");
  const lidEdge = uniform("uLidEdge"), face = uniform("uFace");
  let depth: WebGLTexture | null = null;
  const parts: Array<RobotPart & { buffer: WebGLBuffer; tint: [number, number, number] }> = [];
  function dispose() {
    parts.forEach(({ buffer }) => gl.deleteBuffer(buffer));
    gl.deleteTexture(depth);
    gl.deleteProgram(program);
  }

  try {
    const model = createRobotModel(shape);
    depth = gl.createTexture();
    if (!depth) throw new Error("Could not allocate robot depth map");
    const map = contactMaps.get(shape) ?? robotContactMap(model);
    contactMaps.set(shape, map);
    bindRobotDepth(gl, depth, map);
    for (const part of model) {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error("Could not allocate robot mesh");
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, part.vertices, gl.STATIC_DRAW);
      const rgb = Number.parseInt(part.color.slice(1), 16);
      parts.push({ ...part, buffer, tint: [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255] });
    }
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    dispose,
    draw({ yaw, pitch, roll = 0, lookX = 0, lookY = 0, blink = 0, focus = 0, open = 0,
      accent = 0, secondaryAccent = accent, mini = false }: RobotPose) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.uniform2f(face, lookX * .045, lookY * .038);
      gl.enable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.cullFace(gl.BACK);
      gl.enableVertexAttribArray(positionAttr);
      gl.enableVertexAttribArray(normalAttr);

      // Reflections use the viewing angle directly. A full turn must return
      // the glass and pupil highlights to exactly the same positions.
      const turn = 2 * Math.PI;
      gl.uniform3f(orbit, yaw - turn * Math.round(yaw / turn), pitch + focus * 0.036, roll);

      function drawPart(part: typeof parts[number]) {
        let [x, y, z] = part.position;
        let gazeX = 0, gazeY = 0, width = 1, height = 1, lowerEdge = -2;
        let sin = 0, cos = 1;
        if (part.gesture) {
          const { translate, roll: angle = 0, pivot, oneWay } = part.gesture;
          const value = part.gesture.secondary ? secondaryAccent : accent;
          const drive = oneWay ? Math.abs(value) : value;
          sin = Math.sin(angle * drive);
          cos = Math.cos(angle * drive);
          if (pivot) {
            const [px, py] = pivot;
            const dx = x - px, dy = y - py;
            x = px + dx * cos - dy * sin;
            y = py + dx * sin + dy * cos;
          }
          if (translate) {
            x += translate[0] * drive;
            y += translate[1] * drive;
            z += translate[2] * drive;
          }
        }
        switch (part.motion) {
          case "terminalEyes":
            gazeX = lookX * 0.045;
            gazeY = lookY * 0.038;
            width = mini ? 1.13 : 1;
            height = Math.max(.09, 1.07 + open * .18 - blink * .99 - focus * .37) * (mini ? 1.20 : 1);
            break;
          case "iris":
            gazeX = lookX * 0.101;
            gazeY = lookY * 0.040;
            width = height = (part.finish === "iris" ? 1.04 : .98) - focus * .22;
            break;
          case "lid":
            // Reveal the upper lid down to its moving edge, keeping the rim fixed inside the lens.
            lowerEdge = y + .18 + open * .11 - blink * (.53 + open * .11) - focus * .075;
            break;
          case "specialistEyes":
            gazeX = Math.max(-1, Math.min(1, lookX)) * .049;
            gazeY = Math.max(-1, Math.min(1, lookY)) * .044;
            width = mini ? 1.27 : 1.03;
            height = Math.max(.08, 1.05 + open * .114 - blink * .97 - focus * .32) * (mini ? 1.18 : 1);
            break;
        }
        gl.uniform3f(position, x, y, z);
        gl.uniform2f(look, gazeX, gazeY);
        gl.uniform2f(partRoll, sin, cos);
        gl.uniform2f(scale, width, height);
        gl.uniform3fv(color, part.tint);
        gl.uniform1f(finish, finishes[part.finish]);
        gl.uniform1f(lidEdge, lowerEdge);
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.vertexAttribPointer(positionAttr, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(normalAttr, 3, gl.FLOAT, false, 24, 12);
        gl.drawArrays(gl.TRIANGLES, 0, part.vertices.length / 6);
      }

      parts.forEach(drawPart);
    },
  };
}
