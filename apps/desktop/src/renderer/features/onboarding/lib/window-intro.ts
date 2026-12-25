import { ONBOARDING_INTRO_DURATION_MS, type OnboardingIntroTarget } from "../../../../shared/onboarding-intro";
import fragmentSource from "./window-intro.frag?raw";
import darkPalette from "../assets/prism-dark.webp";
import lightPalette from "../assets/prism-light.webp";

const REVEAL = .879;

const vertexSource = `#version 300 es
void main() {
  vec2 point = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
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

function smooth(start: number, end: number, time: number) {
  const t = Math.max(0, Math.min(1, (time - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

function prepareType({ title, display, frame, ink }: OnboardingIntroTarget, logo: HTMLImageElement) {
  // The child and owner can have different zoom and titlebar insets.
  const sx = innerWidth / display.width;
  const sy = innerHeight / display.height;
  const height = frame.height * sy;
  logo.style.width = Math.min(height * .131, frame.width * sx * .22) + "px";
  logo.style.left = title.x * sx + "px";
  logo.style.top = (frame.y + frame.height / 2) * sy + "px";

  const heading = document.querySelector<HTMLElement>(".onboarding-slogan")!;
  heading.style.color = ink;
  heading.style.left = title.x * sx + "px";
  heading.style.top = title.y * sy + "px";
  const letters = Array.from(title.text, (letter) => {
    const span = document.createElement("span");
    span.textContent = letter;
    return span;
  });
  heading.replaceChildren(...letters);
  const scale = title.width * sx / heading.getBoundingClientRect().width;
  heading.style.transform = `translate(-50%, -50%) scale(${scale})`;
  return (t: number) => {
    const rise = smooth(.295, .464, t);
    const exit = smooth(.535, .635, t);
    const depth = (1 - rise) ** 2;
    logo.style.opacity = String(rise * (1 - exit));
    logo.style.filter = `blur(${(.028 * depth + .018 * exit) * height}px)`;
    const y = height * (.137 * depth - .118 * exit);
    logo.style.transform = `translate(-50%, -50%) translateY(${y}px) scale(${1 - .48 * depth - .14 * exit})`;

    if (t < .614) return;
    heading.style.opacity = "1";
    letters.forEach((letter, index) => {
      const delay = .107 * index / Math.max(1, letters.length - 1);
      const focus = smooth(.614 + delay, .786 + delay, t);
      const blur = (1 - focus) ** 2;
      letter.style.opacity = String(focus);
      letter.style.filter = blur ? `blur(${blur * .23}em)` : "none";
      letter.style.transform = `translateY(${blur * .59}em)`;
    });
  };
}

// The child owns the opening and its sound. The native window owns focus and
// provides the actual arrow and welcome once the animation has finished.
async function prepareIntro(target: OnboardingIntroTarget) {
  const { frame, dark, display } = target;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches) return false;
  const canvas = document.querySelector("canvas")!;
  const logo = document.querySelector("img")!;
  const palette = new Image();
  palette.src = dark ? darkPalette : lightPalette;
  await Promise.all([logo.decode(), palette.decode()]);
  const scale = Math.min(devicePixelRatio, Math.sqrt(2_400_000 / (innerWidth * innerHeight)));
  canvas.width = Math.round(innerWidth * scale);
  canvas.height = Math.round(innerHeight * scale);
  const gl = canvas.getContext("webgl2", {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return false;
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertexSource));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragmentSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "Unable to link intro program");
  }
  gl.useProgram(program);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, palette);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const progress = uniform("progress");
  const { width, height } = display;
  gl.uniform2f(uniform("resolution"), canvas.width, canvas.height);
  gl.uniform1i(uniform("dark"), Number(dark));
  gl.uniform1f(uniform("corner"), 19 / height);
  gl.uniform4f(uniform("frame"),
    (frame.x + (frame.width - width) / 2) / height,
    (frame.y + (frame.height - height) / 2) / height,
    frame.width / (2 * height), frame.height / (2 * height));

  const drawType = prepareType(target, logo);
  const draw = (t: number) => {
    gl.uniform1f(progress, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawType(t);
    // Fade the complete layer so the aligned heading never dims.
    document.body.style.opacity = String(1 - smooth(REVEAL, 1, t));
  };
  const sound = document.querySelector("audio");
  const stopSound = () => sound?.pause();
  const close = () => {
    stopSound();
    window.close();
  };
  canvas.addEventListener("webglcontextlost", close);
  window.addEventListener("pointerdown", close);
  window.addEventListener("pagehide", stopSound, { once: true });
  motion.addEventListener("change", close);

  let covered: (() => void) | undefined;
  let revealing: (() => void) | undefined;
  Object.assign(window, {
    introCovered: new Promise<void>((resolve) => { covered = resolve; }),
    introRevealing: new Promise<void>((resolve) => { revealing = resolve; }),
    playIntro: () => new Promise<void>((resolve) => {
      const start = performance.now();
      // Keep the animation clock independent of media loading and playback failures.
      void sound?.play().catch(() => {});
      const tick = (now: number) => {
        const t = Math.max(0, (now - start) / ONBOARDING_INTRO_DURATION_MS);
        if (t >= 1) {
          stopSound();
          return resolve();
        }
        draw(t);
        // Wait for a composited, opaque window before revealing its owner.
        if (covered && t >= .31) {
          requestAnimationFrame(covered);
          covered = undefined;
        }
        if (revealing && t >= REVEAL) {
          revealing();
          revealing = undefined;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }),
  });
  draw(0);
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return !motion.matches && !gl.isContextLost();
}

Object.assign(window, { prepareIntro });
