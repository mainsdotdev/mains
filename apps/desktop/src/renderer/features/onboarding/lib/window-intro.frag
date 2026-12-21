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
float bell(float x) { return exp(-x*x); }

float noiseAt(vec2 pixel) {
  vec3 r = fract(pixel.xyx*vec3(.1031,.1030,.0973));
  r += dot(r,r.yzx+33.33);
  return fract((r.x+r.y)*r.z)-.5;
}

// Keep most of the emulsion still. Only the finer layer changes at 24 fps.
// Weight the grain toward midtones and clear it before the welcome appears.
float filmGrain(vec2 pixel, vec3 scene) {
  float fixedGrain = .76*noiseAt(pixel)+.4*noiseAt(pixel*.693);
  float movingGrain = .4*noiseAt(pixel+floor(time*24.)*vec2(17.,91.));
  float luma = clamp(dot(scene,vec3(.225,.673,.102)),0.,1.);
  float contrast = .46+.54*sqrt(4.*luma*(1.-luma));
  float envelope = smoothstep(0.,.305,time)*(1.-smoothstep(2.03,2.65,time));
  return .208*(fixedGrain+movingGrain)*contrast*envelope;
}

// The mark reaches both sides of the PNG. Feather the image boundary too.
float maskAt(vec2 uv, float footprint) {
  vec2 margin = .5-abs(uv-.5);
  float edge = smoothstep(-.5*footprint,.5*footprint,min(margin.x,margin.y));
  float lod = log2(footprint*float(textureSize(logo,0).x));
  return textureLod(logo,uv,lod).a*edge;
}

// Sample the same logo at a softer mip level for the rim of the reflection.
vec3 reflection(vec3 scene, vec2 uv, vec2 q, float softness) {
  vec2 d = vec2(.04,0.);
  vec2 slope = vec2(maskAt(uv-d.xy,d.x)-maskAt(uv+d.xy,d.x),
                    maskAt(uv-d.yx,d.x)-maskAt(uv+d.yx,d.x));
  float strength = length(slope);
  float bevel = min(strength,1.);
  vec2 normal = slope/max(.1,strength);
  float light = dot(normal,vec2(-.707));
  vec3 tint = mix(vec3(.39,.62,1.),vec3(1.,.52,.21),.5+.5*normal.x);
  float diagonal = q.x-.54*q.y;
  float gloss = bell((diagonal+1.18-1.99*smoothstep(.97,1.95,time))/.176);
  vec3 under = scene*.73+.14+vec3(.048,.066,.095)*normal.y+.06*sin(8.*diagonal-3.*time);
  vec3 face = mix(under,ink,smoothstep(.97,1.72,time));
  return clamp(face+softness*(bevel*(light*.35+.22*tint)+gloss*.47-.064*q.y),0.,1.);
}

vec3 risingMark(vec3 scene, vec2 p) {
  float rise = 1.-pow(1.-smoothstep(.745,1.93,time),1.48);
  float settle = ease(2.055,3.015,time);
  vec2 center = mix(vec2(-.012,.183)*(1.-rise),mark.xy,settle);
  float size = mix(mix(.157,.187,rise),mark.z,settle);
  vec2 q = (p-center)/size;
  // Bound the mip samples to the mark and its moving waterline.
  if (max(abs(q.x),abs(q.y)) > 1.) return scene;
  float footprint = 1./(size*resolution.y);
  vec2 dimensions = vec2(textureSize(logo,0));
  vec2 aspect = vec2(1.,dimensions.x/dimensions.y);

  // Once clear of the wave, use the unmodified welcome mask all the way down.
  if (time >= 1.93) return mix(scene,ink,maskAt(q*aspect+.5,footprint));

  float roll = .118*(1.-rise);
  q = mat2(cos(roll),sin(roll),-sin(roll),cos(roll))*q;
  float pitch = .89*(1.-rise);
  q.y /= cos(pitch)-q.y*.17*sin(pitch);
  q.x *= 1.+.16*q.y*sin(pitch);
  float water = center.y+size*mix(-.71,.88,smoothstep(.83,1.86,time))
              + .021*sin(15.*p.x+4.41*time)+.012*sin(7.3*p.x-4.9*time);
  float line = water-p.y;
  q.x += .026*bell(line/.044)*sin(31.*p.y+6.*time);
  float softness = 1.-smoothstep(1.03,1.84,time);
  vec2 uv = q*aspect+.5;
  float mask = maskAt(uv,footprint+.004*softness*softness/size);
  float cover = smoothstep(-.031,.035,line)*smoothstep(.79,1.1,time);
  float rim = .068*bell(line/.022)*(1.-smoothstep(0.,.11,abs(p.x)));
  vec3 face = reflection(scene,uv,q,softness);
  return mix(scene,face,mask*cover)
       + rim*vec3(1.,.715,.424)*softness*smoothstep(.85,1.1,time);
}

// Uncover the mounted welcome in place while the outer silhouette contracts
// to the native window, including its offset on the current display.
float overlayAlpha(vec2 p) {
  float settle = ease(2.865,3.64,time);
  vec2 display = .5*resolution/resolution.y+vec2(.022,.048);
  vec2 bounds = mix(display,frame.zw,settle);
  float edge = roundedBox(p-frame.xy*settle,bounds,mix(.04,corner,settle));
  float aa = .8/resolution.y;
  float outside = smoothstep(-aa,aa,edge);
  float nativeEdge = roundedBox(p-frame.xy,frame.zw,corner);
  float delay = .2*smoothstep(-.25,1.2,(p.y-frame.y)/mark.z);
  float show = smoothstep(2.79+delay,3.30+delay,time);
  if (p.y < mark.y+.68*mark.z) show = smoothstep(3.015,3.18,time);
  // Hide the real border until the two outlines are within a few pixels.
  // Otherwise the desktop shows through a second, translucent rim.
  float aligned = 1.-smoothstep(0.,3.*aa,nativeEdge-edge);
  float fade = mix(show,aligned,smoothstep(-2.*corner,-.25*corner,nativeEdge));
  return (1.-outside)*(1.-fade);
}

void main() {
  vec2 pixel = vec2(gl_FragCoord.x,resolution.y-gl_FragCoord.y);
  vec2 p = (pixel-.5*resolution)/resolution.y;
  vec4 paint = texture(wave,screenUV);
  vec3 scene = mix(surface,paint.rgb,paint.a);
  if (time > .785) scene = risingMark(scene,p);
  if (time < 2.65) scene += filmGrain(pixel,scene);
  float alpha = time < 2.79 ? 1. : overlayAlpha(p);
  color = vec4(clamp(scene,0.,1.)*alpha,alpha);
}
