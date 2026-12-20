#version 300 es
precision highp float;

in vec2 screenUV;
uniform float time;
uniform bool dark;
uniform vec3 surface;
out vec4 color;

float bell(float x) { return exp(-x*x); }
float pool(vec2 p, vec2 center, vec2 radius) {
  vec2 d = (p-center)/radius;
  return exp(-dot(d,d));
}

// The middle rises first. As the two sides catch up, a trough travels right.
float crest(float x, float t, float swell, float spread) {
  float a = x-.024*sin(t*3.37-3.6)-.041*(t-1.14);
  float middle = .139+.245*smoothstep(.453,.606,a)+.054*bell((a-.238)/.104);
  float first = mix(.461+.183*smoothstep(-.021,.278,a),middle,smoothstep(.289,.355,a))
              + .286*smoothstep(.697,1.041,a) - .004*bell((a-.731)/.096);
  float b = x-.044*sin(t*3.02-5.)+.028*(1.7-t);
  float second = .1+.235*smoothstep(.058,.264,b)-.115*smoothstep(.264,.423,b)
               + .312*smoothstep(.423,.706,b)-.361*smoothstep(.759,.850,b)
               + .179*smoothstep(.96,1.047,b);
  float start = 1.095+.091*(1.-smoothstep(0.,.287,t))+.034*cos(x*8.4-t*2.)+.028*sin(11.*x+t*3.7);
  return mix(start,mix(first,second,spread),swell)+.009*sin(15.*x+3.6*t)*sin(8.*x-2.7*t);
}

// Sample two diffusion radii along the same contour. The hot lip stays
// narrow, while the amber beneath it flows around the cooler blue pools.
vec2 diffuseWave(vec2 p, float t, float swell, float spread) {
  vec2 energy = vec2(0.), weight = vec2(0.);
  for (int i = -12; i <= 12; ++i) {
    float offset = .016*float(i);
    float d = p.y-crest(p.x+offset,t,swell,spread);
    vec2 w = exp(-offset*offset*vec2(696.,91.));
    energy += w*vec2(smoothstep(-.109,.093,d),smoothstep(-.326,.632,d));
    weight += w;
  }
  return energy/weight;
}

vec3 pigment(float depth) {
  vec3 flame = dark ? vec3(.91,.208,.017) : vec3(.992,.393,.184);
  vec3 amber = dark ? vec3(.726,.322,.08) : vec3(1.,.636,.355);
  vec3 gold = dark ? vec3(.649,.498,.155) : vec3(.978,.792,.496);
  vec3 smoke = dark ? vec3(.504,.501,.427) : vec3(.875,.824,.719);
  vec3 slate = dark ? vec3(.339,.388,.452) : vec3(.674,.762,.845);
  vec3 blue = dark ? vec3(.091,.171,.36) : vec3(.348,.537,.84);
  vec3 deep = dark ? vec3(.015,.109,.289) : vec3(.22,.361,.696);
  vec3 ink = dark ? vec3(.008,.109,.193) : vec3(.149,.275,.607);
  vec3 c = mix(flame,amber,smoothstep(-.014,.157,depth));
  c = mix(c,gold,smoothstep(.09,.321,depth));
  c = mix(c,smoke,smoothstep(.307,.502,depth));
  c = mix(c,slate,smoothstep(.442,.64,depth));
  c = mix(c,blue,smoothstep(.59,.938,depth));
  c = mix(c,deep,smoothstep(.904,1.227,depth));
  return mix(c,ink,smoothstep(1.128,1.36,depth));
}

void main() {
  float t = time;
  vec2 uv = vec2(screenUV.x,1.-screenUV.y);
  float swell = smoothstep(-.19,1.18,t), spread = smoothstep(1.04,1.8,t);
  float lift = max(0.,(t-1.52)/.905);
  vec2 p = uv+vec2(.008*sin(8.*uv.y+3.2*t+.8)+.012*cos(5.*uv.x+2.*uv.y-3.2*t),
                   1.02*lift*lift+.008*cos(6.*uv.x-5.*uv.y+3.*t)+.005*sin(13.*uv.x+4.*uv.y+3.47*t));
  vec2 energy = diffuseWave(p,t,swell,spread);
  float skin = energy.x, body = energy.y;
  vec2 v = p-vec2(0.,.98*(1.-swell));
  v += .017*vec2(cos(8.*v.y+t*2.9-2.*v.x),sin(9.*v.x-3.*t+2.*v.y));
  float cool = (.714-.702*spread)*pool(v,vec2(.724+.021*sin(2.6*t),.582-.094*(t-1.18)),vec2(.162,.17))
             + .789*spread*pool(v,vec2(.009,.266),vec2(.126,.179))
             + .967*pool(v,vec2(.5+.05*sin(2.7*t+1.9),1.027-.532*(t-1.742)),vec2(.177,.219))
             + (.28+.665*spread)*pool(v,vec2(-.047,.849-.14*(t-1.28)),vec2(.162,.167))
             + (.324-.258*spread)*pool(v,vec2(.836,.986-.176*(t-1.22)),vec2(.21,.292));
  float valley = pool(v,vec2(.234,.62-.32*spread),vec2(.171,.244))
               + spread*pool(v,vec2(.692,.544),vec2(.183,.256));
  float depth = (body-.236)*.615+.032*sin(9.*v.x+3.8*v.y-2.1*t);
  depth += .18*(1.-spread)*pool(v,vec2(.456,.226),vec2(.105,.234))
         + .206*spread*pool(v,vec2(.943,.245),vec2(.103,.27))
         - .055*spread*pool(v,vec2(.68,.82),vec2(.079,.26))
         + .045*(1.-spread)*pool(v,vec2(0.,.93),vec2(.168,.228))
         + .114*pool(v,vec2(.226,.991),vec2(.264,.191))
         + .031*pool(v,vec2(.299,.647),vec2(.216,.197))
         - .046*pool(v,vec2(.349,.361),vec2(.061,.388))
         - .157*(1.-spread)*pool(v,vec2(.922,.711),vec2(.092,.222))
         + .075*pool(v,vec2(-.039,.706),vec2(.076,.278))
         + .069*spread*pool(v,vec2(.43,.66),vec2(.1,.39))
         + .125*spread*pool(v,vec2(.984,.868),vec2(.16,.756))
         + cool*smoothstep(.34,.733,skin)-.053*valley;
  depth *= smoothstep(.486,.729,skin);
  float rim = pow(min(1.,skin/.567),1.45);
  float haze = pow(min(1.,(skin+.26*smoothstep(.05,.38,body))/.958),1.1);
  float opacity = mix(rim,haze,.86*valley)*(1.-.281*valley*bell((skin-.439)/.245));

  float tail = uv.y+.1*sin(6.39*uv.x-3.3*t)+.08*cos(13.1*uv.x+2.8*t);
  float drain = smoothstep(1.66,2.46,t);
  float dissolve = .47*smoothstep(1.84,2.405,t)+.53*smoothstep(-.82,.62,tail+2.945*drain-2.049);
  // Leave room for grain in the highlights and shadows. Dissolving the
  // whole field restores the exact theme surface underneath the logo.
  vec3 paper = max(surface-(dark ? vec3(.024,.024,.019) : vec3(.024,.027,.030)),0.);
  color = vec4(mix(paper,pigment(depth),opacity),1.-dissolve);
}
