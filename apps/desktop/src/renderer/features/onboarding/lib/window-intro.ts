import type { OnboardingIntroTarget } from "../../../../shared/onboarding-intro";
import { hexToRgb } from "@/lib/color";
import fragmentSource from "./window-intro.frag?raw";
import waveSource from "./intro-wave.frag?raw";

const vertexSource = `#version 300 es
out vec2 screenUV;
void main() {
  vec2 point = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  screenUV = point;
  gl_Position = vec4(point*2. - 1., 0., 1.);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Unable to create intro shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "Unable to compile intro shader");
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, vertex: WebGLShader, fragment: string) {
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "Unable to link intro program");
  }
  return program;
}

// This renderer lives only as long as its sandboxed window. It has no preload
// or app state. The native owner waits for a painted frame before showing it.
async function prepareIntro({ frame, mark, dark, display, surface, ink }: OnboardingIntroTarget) {
  const canvas = document.querySelector("canvas")!;
  const image = document.querySelector("img")!;
  await image.decode();
  // Bound fragment work on Retina and ultrawide displays.
  const scale = Math.min(devicePixelRatio, Math.sqrt(2_400_000 / (innerWidth * innerHeight)));
  canvas.width = Math.round(innerWidth * scale);
  canvas.height = Math.round(innerHeight * scale);
  const gl = canvas.getContext("webgl2", {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return false;
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
  const program = link(gl, vertex, fragmentSource);
  const wave = link(gl, vertex, waveSource);

  // Diffuse the soft color field at a fixed cost. The logo, grain and
  // handoff still use the full canvas resolution on Retina displays.
  const waveWidth = 480;
  const waveHeight = 300;
  const field = gl.createFramebuffer();
  const texture = gl.createTexture();
  if (!field || !texture) return false;
  gl.useProgram(wave);
  const waveTime = gl.getUniformLocation(wave, "time");
  const background = hexToRgb(surface);
  gl.uniform3f(gl.getUniformLocation(wave, "surface"), ...background);
  gl.uniform1i(gl.getUniformLocation(wave, "dark"), Number(dark));
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, waveWidth, waveHeight);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, field);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;

  gl.useProgram(program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const time = uniform("time");
  gl.uniform2f(uniform("resolution"), canvas.width, canvas.height);
  gl.uniform1i(uniform("wave"), 1);
  gl.uniform3f(uniform("surface"), ...background);
  gl.uniform3f(uniform("ink"), ...hexToRgb(ink));
  // The two windows may have a different zoom. Normalize by native bounds.
  const { width, height } = display;
  const x = (px: number) => (px - width / 2) / height;
  const y = (px: number) => px / height - 0.5;
  gl.uniform4f(uniform("frame"), x(frame.x + frame.width / 2), y(frame.y + frame.height / 2),
    frame.width / (2 * height), frame.height / (2 * height));
  gl.uniform3f(uniform("mark"), x(mark.x), y(mark.y), mark.width / height);
  gl.uniform1f(uniform("corner"), 19 / height);
  let waveDone = false;
  const draw = (seconds: number) => {
    if (!waveDone) {
      // Let the crest linger behind the mark while its reflection comes into focus.
      const waveSeconds = seconds * 0.953;
      gl.bindFramebuffer(gl.FRAMEBUFFER, field);
      gl.viewport(0, 0, waveWidth, waveHeight);
      gl.useProgram(wave);
      gl.uniform1f(waveTime, waveSeconds);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Draw the fully dissolved surface once, even after a dropped frame.
      waveDone = waveSeconds >= 2.42;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.uniform1f(time, seconds);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches) return false;
  const close = () => window.close();
  canvas.addEventListener("webglcontextlost", close);
  window.addEventListener("pointerdown", close);
  motion.addEventListener("change", close);
  Object.assign(window, {
    playIntro: () => new Promise<void>((resolve) => {
      const start = performance.now();
      const tick = (now: number) => {
        const seconds = Math.max(0, (now - start) / 1000);
        if (seconds >= 3.65) return resolve();
        draw(seconds);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }),
  });
  draw(0);
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return !gl.isContextLost();
}

Object.assign(window, { prepareIntro });
