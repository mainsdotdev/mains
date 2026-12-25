#version 300 es
precision highp float;

uniform sampler2D palette;
uniform vec2 resolution;
uniform vec4 frame; // center and half-size in display height units
uniform float corner;
uniform float progress;
uniform bool dark;
out vec4 color;

float noise(vec2 pixel) {
  vec3 p = fract(pixel.xyx*vec3(.1031,.1030,.0973));
  p += dot(p,p.yzx+33.33);
  return fract((p.x+p.y)*p.z)-.5;
}

float pool(vec2 p, vec2 center, vec2 radius) {
  vec2 d = (p-center)/radius;
  return exp(-dot(d,d));
}

float windowMask(vec2 local) {
  vec2 d = abs(local)-frame.zw+corner;
  float edge = length(max(d,0.))+min(max(d.x,d.y),0.)-corner;
  float aa = .8/resolution.y;
  return 1.-smoothstep(-aa,aa,edge);
}

// Three soft lobes roll around one another before the light opens.
// All layers share the same expansion, including the translucent fringe.
vec4 bloom(vec2 p, float opening) {
  float ignite = smoothstep(0.,.071,progress);
  float turn = 7.8*progress+.55*opening;
  float size = (.075+.07*ignite+.009*sin(22.*progress))*(1.+5.*opening*opening);
  vec2 q = mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*p/size;
  q += .085*vec2(sin(2.7*q.y+turn),cos(2.5*q.x-turn));
  float blue = pool(q,vec2(-.26,.05),vec2(.72,.81));
  float cyan = pool(q,vec2(.41,.03),vec2(.74,.64));
  float crown = pool(q,vec2(-.18,-.48),vec2(.46,.53));
  float pearl = pool(q,vec2(-.44,.46),vec2(.43,.46));
  float light = blue+cyan+crown*.8+pearl*.72;
  vec3 tint = mix(vec3(.063,.18,.99),vec3(.055,.68,1.),cyan);
  tint = mix(tint,vec3(.52,.78,1.),.68*crown);
  tint = mix(tint,vec3(.94,.91,.96),.62*pearl);
  tint += vec3(.09,.08,.03)*blue;
  return vec4(tint,ignite*(1.-exp(-1.75*light)));
}

// Pull the colors of the welcome artwork through a slowly turning field.
// The displacement and zoom both reach zero before the native handoff.
vec3 ribbons(vec2 uv) {
  float t = progress*6.;
  float motion = 1.-smoothstep(.64,.925,progress);
  vec2 q = uv-.5;
  vec2 flow = vec2(sin(4.6*q.y+1.65*t+.7*sin(4.*q.x)),
                   cos(4.1*q.x+1.35*t+1.3*q.y));
  vec2 drift = vec2(cos(1.5*t),sin(1.85*t));
  float fieldAspect = frame.z/frame.w;
  float imageAspect = float(textureSize(palette,0).x)/float(textureSize(palette,0).y);
  vec2 cover = min(vec2(1.),vec2(fieldAspect/imageAspect,imageAspect/fieldAspect));
  vec2 sampleAt = .5+cover*(q*(1.-.24*motion)+motion*(.115*flow+.083*drift));
  vec3 scene = texture(palette,sampleAt).rgb;
  float shine = pool(q,vec2(.33*cos(t*1.56),.24*sin(t*1.85)),vec2(.48,.55));
  return scene+motion*vec3(.029,.114,.32)*shine;
}

void main() {
  vec2 pixel = vec2(gl_FragCoord.x,resolution.y-gl_FragCoord.y);
  vec2 p = (pixel-.5*resolution)/resolution.y;
  vec2 local = p-frame.xy;
  float inside = windowMask(local);
  float opening = smoothstep(.181,.294,progress);
  float cover = smoothstep(.224,.294,progress)*inside;
  float dim = (dark ? .84 : .73)*(1.-smoothstep(.29,.59,progress));
  float alpha = mix(dim,1.,cover);
  vec3 rgb = vec3(.009,.017,.041)*dim*(1.-cover);
  if (cover>0.) {
    vec3 scene = ribbons(.5+.5*local/frame.zw);
    // Mean brightness of the grain layer on the mounted welcome.
    rgb += cover*mix(scene,vec3(.5),.062);
  }
  if (progress<.435) {
    vec4 light = bloom(p-frame.xy*opening,opening);
    float intensity = light.a*(1.-smoothstep(.241,.435,progress));
    intensity *= mix(1.,inside,smoothstep(.189,.29,progress));
    rgb = mix(rgb,light.rgb,intensity);
    alpha = mix(alpha,1.,intensity);
  }
  float grain = .77*noise(pixel)+.35*noise(pixel+floor(progress*144.)*vec2(17.,91.));
  rgb += grain*alpha*mix(.031,.112,smoothstep(0.,.14,progress))*(1.-.36*smoothstep(.59,.91,progress));
  color = vec4(clamp(rgb,vec3(0.),vec3(alpha)),alpha);
}
