import type { RobotPart } from "./assistant-robot-mesh";

// A small front-depth map in model space keeps shadows attached to the case
// during rotation. Bake once per shape, excluding moving parts and eyes.
const MAP_SIZE = 176;
const MAP_SCALE = 0.455;

export function robotContactMap(parts: readonly RobotPart[]): Uint8Array {
  const map = new Uint8Array(MAP_SIZE * MAP_SIZE);
  const scale = MAP_SIZE * MAP_SCALE;
  for (const { vertices: data, position, gesture, motion } of parts) {
    if (gesture || motion !== "fixed") continue;
    // Rasterize front-facing triangles. Each vertex has xyz and a normal.
    for (let i = 0; i < data.length; i += 18) {
      const x0 = (position[0] + data[i]) * scale + (MAP_SIZE - 1) / 2;
      const y0 = (position[1] + data[i + 1]) * scale + (MAP_SIZE - 1) / 2;
      const ax = (data[i + 6] - data[i]) * scale, ay = (data[i + 7] - data[i + 1]) * scale;
      const bx = (data[i + 12] - data[i]) * scale, by = (data[i + 13] - data[i + 1]) * scale;
      const area = ax * by - ay * bx;
      if (area <= .0001) continue;
      const z0 = position[2] + data[i + 2];
      const az = data[i + 8] - data[i + 2], bz = data[i + 14] - data[i + 2];
      const bottom = Math.max(0, Math.ceil(y0 + Math.min(0, ay, by)));
      const top = Math.min(MAP_SIZE - 1, Math.floor(y0 + Math.max(0, ay, by)));
      const left = Math.max(0, Math.ceil(x0 + Math.min(0, ax, bx)));
      const right = Math.min(MAP_SIZE - 1, Math.floor(x0 + Math.max(0, ax, bx)));
      for (let y = bottom; y <= top; y++) {
        for (let x = left; x <= right; x++) {
          const a = ((x - x0) * by - (y - y0) * bx) / area;
          const b = ((y - y0) * ax - (x - x0) * ay) / area;
          if (a < -1e-5 || b < -1e-5 || a + b > 1.00001) continue;
          const z = Math.round((z0 + a * az + b * bz + 1) * 127.5);
          const index = y * MAP_SIZE + x;
          map[index] = Math.max(map[index], Math.min(255, z));
        }
      }
    }
  }
  return map;
}

export function bindRobotDepth(gl: WebGLRenderingContext, texture: WebGLTexture, map: Uint8Array) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, MAP_SIZE, MAP_SIZE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, map);
}

export const fragmentSource = `
precision highp float;
uniform vec3 uColor;
uniform float uFinish;
uniform float uLidEdge;
uniform vec3 uOrbit;
uniform sampler2D uDepth;
uniform vec2 uFace;
varying vec3 vNormal;
varying vec3 vSurface;
varying vec3 vLocal;

float occlusion(vec2 offset) {
  float depth = texture2D(uDepth, (vSurface.xy + offset) * ${MAP_SCALE} + .5).r * 2.0 - 1.0;
  float dz = depth - vSurface.z;
  return smoothstep(.007, .085, dz) * (1.0 - smoothstep(.18, .49, dz));
}

float glow(vec2 p, vec2 radii) {
  vec2 uv = p / radii;
  return exp(-dot(uv, uv));
}

float spot(vec2 p, float r) {
  return 1.0 - smoothstep(r * .72, r, length(p));
}

void main() {
  if (vSurface.y < uLidEdge) discard;
  vec3 n = normalize(vNormal);
  float x = vSurface.x, y = vSurface.y;
  vec3 view = vec3(0., 0., 1.);
  vec3 key = normalize(vec3(-.57, .79, .76));
  vec3 fill = normalize(vec3(.76, .08, .50));
  float rim = pow(max(0., 1. - abs(n.z)), 2.25);
  float top = clamp(.52 + .57 * y - .17 * x, 0., 1.);
  float diffuse = .49 + .32 * max(0., dot(n, key)) + .14 * max(0., dot(n, fill)) + .09 * n.y + .19 * top;
  float spec = max(0., dot(n, normalize(key + view)));
  float right = max(0., dot(n, normalize(fill + view)));
  vec3 tint = mix(vec3(.86, .90, 1.), vec3(1.05, 1.02, .97), clamp(n.y * .45 + top * .56 + .32, 0., 1.));
  vec3 rgb = uColor * diffuse * tint;
  vec3 cool = vec3(.72, .88, 1.);
  vec3 warm = vec3(1., .94, .82);
  vec2 p = vLocal.xy;

  if (uFinish == METAL) {
    float stripe = smoothstep(-.48, .93, n.y * .7 + y - .28 * x);
    float softbox = exp(-pow(abs((y - .36 - .2 * x + .30 * n.y) * 5.), 2.));
    float brush = fract(sin(floor(vSurface.y * 355.) * 17.1) * 81.7) - .5;
    rgb *= .87 + .13 * stripe;
    rgb += warm * (.12 * pow(spec, 6.) + .26 * pow(spec, 52.) + .07 * softbox) * (.65 + .35 * n.z);
    rgb += cool * (.20 * rim + .19 * pow(right, 48.)) + vec3(brush * .022);
  } else if (uFinish == GLASS || uFinish == DISPLAY) {
    vec2 reflection = p + vec2(.10 * uOrbit.x, -.06 * uOrbit.y);
    float band = exp(-pow(abs((reflection.x + .5 * reflection.y + .33) * 6.8), 2.));
    rgb *= .51 + .30 * top;
    rgb += pow(spec, 18.) * .16 * warm + cool * (.095 * rim + .11 * pow(right, 20.));
    rgb += cool * (.052 * band + .069 * smoothstep(-.055, .32, reflection.y - .23 * reflection.x)) * max(0., n.z);
    if (uFinish == DISPLAY) {
      vec2 glass = p + vec2(.065 * uOrbit.x, -.075 * uOrbit.y);
      vec2 eyes = vec2(abs(p.x - uFace.x) - .228, p.y - uFace.y);
      rgb *= .86;
      rgb += vec3(1., .48, .14) * glow(eyes, vec2(.124, .089)) * .29;
      rgb += cool * glow(glass + vec2(.26, -.21), vec2(.25, .057)) * .115;
      rgb += vec3(.012) * cos(p.y * 185.);
    }
  } else if (uFinish == LIGHT) {
    rgb = uColor * (.97 + .09 * top) + vec3(.056, .047, .025);
    rgb += warm * glow(p + vec2(.018, -.04), vec2(.031, .021)) * .24;
  } else if (uFinish == IRIS) {
    float r = length(p);
    float t = atan(p.y, p.x);
    rgb = uColor * (.78 - .26 * p.y + .026 * sin(t * 61.) + .25 * glow(p + vec2(-.052, .154), vec2(.18, .13)));
    rgb += vec3(.18) * (1. - smoothstep(.128, .143, r)) + .08;
    rgb *= 1. - .28 * smoothstep(.198, .228, r);
  } else if (uFinish == PUPIL) {
    rgb = vec3(.044, .062, .073) + cool * .10 * smoothstep(-.12, .13, p.y - .3 * p.x);
    rgb += cool * .1 * smoothstep(.103, .135, length(p));
    vec2 at = p + vec2(.044, -.046) + vec2(.065 * uOrbit.x, -.059 * uOrbit.y);
    rgb += .79 * spot(at, .035) + cool * glow(at, vec2(.049)) * .3;
    rgb += .64 * spot(at - vec2(.062, -.036), .014);
  } else {
    rgb += warm * (.09 * pow(spec, 11.) + .115 * pow(spec, 64.));
    rgb += cool * (.092 * rim + .075 * pow(right, 32.));
  }

  if (n.z > .28 && vSurface.z > 0. && uFinish <= GLASS && uLidEdge < -1.) {
    float nearOcclusion = (occlusion(vec2(-.037, .015)) + occlusion(vec2(.024, .033)) +
      occlusion(vec2(.017, -.034)) + occlusion(vec2(-.025, -.027))) * .25;
    float farOcclusion = (occlusion(vec2(-.094, .063)) + occlusion(vec2(.009, .117)) +
      occlusion(vec2(-.06, .005)) + occlusion(vec2(.068, .06))) * .25;
    float amount = (.94 * nearOcclusion + .83 * farOcclusion) * smoothstep(.28, .8, n.z);
    rgb *= max(vec3(1.) - vec3(.44, .47, .5) * amount, vec3(.48));
  }
  rgb += vec3(.22) * (1. - smoothstep(0., .012, vSurface.y - uLidEdge));
  gl_FragColor = vec4(rgb, 1.);
}
`;
