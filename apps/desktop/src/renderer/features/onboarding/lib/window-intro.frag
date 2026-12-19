#version 300 es
precision highp float;

in vec2 screenUV;
uniform vec2 resolution;
// Distances use the display height as one unit, including the final frame.
uniform vec4 frame; // center.xy, half-size.zw
uniform vec3 mark;  // center.xy, width
uniform float corner;
uniform sampler2D logo;
uniform sampler2D wave;
uniform vec3 surface;
uniform vec3 ink;
uniform float time;
out vec4 color;

float ease(float a, float b, float t) {
  float x = clamp((t-a)/(b-a), 0., 1.);
  return x*x*x*(10. + x*(-15. + 6.*x));
}
float roundedBox(vec2 p, vec2 halfSize, float radius) {
  vec2 d = abs(p) - halfSize + radius;
  return length(max(d,0.)) + min(max(d.x,d.y),0.) - radius;
}

void main() {
  float t = time;
  vec2 p = (vec2(gl_FragCoord.x, resolution.y-gl_FragCoord.y) - .5*resolution)/resolution.y;
  vec4 paint = texture(wave,screenUV);
  vec3 scene = mix(surface,paint.rgb,paint.a);

  // Reveal the rising mark through a rolling liquid edge while the wave
  // is still at full strength. Land exactly on the measured CSS mask.
  float rise = smoothstep(1.04,1.78,t);
  float settle = ease(2.04,2.70,t);
  vec2 center = mix(vec2(0.,.118*(1.-rise)),mark.xy,settle);
  float size = mix(.135+.039*rise,mark.z,settle);
  vec2 dimensions = vec2(textureSize(logo,0));
  vec2 uv = (p-center)/size*vec2(1.,dimensions.x/dimensions.y)+.5;
  float mask = texture(logo,uv).a;
  if (abs(uv.x-.5) <= .5 && abs(uv.y-.5) <= .5) {
    float line = mix(-.27,1.27,rise)+.095*sin(5.3*uv.x+6.7*t);
    float cover = smoothstep(-.18,.17,line-uv.y);
    scene = mix(scene,ink,mask*cover);
  }

  // The live welcome is already underneath the overlay. Reveal its content
  // from top to bottom, followed by the desktop outside the native window.
  float edge = roundedBox(p-frame.xy,frame.zw,corner);
  float reveal = .16*smoothstep(-.04,.16,p.y-frame.y);
  float delay = mix(reveal,.28,smoothstep(-.08,0.,edge));
  float alpha = 1.-smoothstep(2.60+delay,3.17+delay,t);
  float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))))-.5;
  color = vec4(clamp(scene+.044*paint.a*grain,0.,1.)*alpha,alpha);
}
