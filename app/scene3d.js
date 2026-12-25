// Voyage scene: the cinematic 3D version of the tour map. Every solar system is a grand tour, every
// planet a stage, and the road in space between them is the race route.
//
// Everything on screen is allocated once and reused: planets, road, belt and textures are pooled, so
// changing system repaints them in place. Nebula and planet surfaces are baked to textures when a
// system is built; per-frame shaders only sample those.
//
// The rider, the ships and the far sky also exist as assets built with Blender (see blender/). They are loaded
// from ./assets/ and take the place of the shapes drawn here; whatever does not load keeps its drawn version.
//
// Frame order: advance state -> pose the ship -> pose the camera -> write uniforms -> render passes.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const SPACE = '#0b0a1f', INK = '#f4f1ff', WHITE = '#ffffff';
const YELLOW = '#ffd23f', GREEN = '#3ddc84', RED = '#ff4d6d', CYAN = '#4cc9f0', VIOLET = '#8f7bff';
const JERSEYS = [YELLOW, GREEN, RED, CYAN, INK];
const LANES = new Map([['work', YELLOW], ['career', RED], ['learning', GREEN], ['life', CYAN]]);
const TRAILS = new Map([['yellow', [YELLOW]], ['green', [GREEN]], ['polka', [RED, INK]],
  ['rainbow', [RED, YELLOW, GREEN, CYAN, VIOLET]]]);
const TYPES = ['sprint', 'hilly', 'mountain'];
const UNKNOWN = 3;            // surface type of a planet whose stage type is not known yet

// The four solar systems. `star` lights everything, `a` and `b` tint the nebula, `sun` picks the body in the
// background, `theme` the kind of world.
const LOOKS = [
  { theme: 0, star: '#ffb45e', a: '#6a4dff', b: '#1f9fd6', density: 0.95, scale: 1.5, sun: 'giant', roll: 0.2, size: 1 },          // rocky and terrestrial
  { theme: 1, star: '#ff8a6a', a: '#ff3d8e', b: '#2f6bff', density: 1.05, scale: 1.7, sun: 'binary', roll: -0.15, size: 1 },       // gas giants
  { theme: 2, star: '#a8dcff', a: '#2fd6d0', b: '#5a6dff', density: 0.9, scale: 2.1, sun: 'giant', roll: 2.2, size: 0.72 },        // ice worlds
  { theme: 3, star: '#ff5a2c', a: '#ff7a1f', b: '#a01f5a', density: 1.0, scale: 1.4, sun: 'giant', roll: 4.0, size: 1.22 },        // molten worlds
];
// Where the sun sits from the middle of the establishing shot (degrees right and up), and the half-angle
// of its picture in the sky.
// `at` is where it hangs in the establishing shot, as a fraction of the way from the middle to the edge of the
// clear part of the window; `right` and `up` set the direction its light comes from, which is staged.
const BODIES = { giant: { right: -25, up: 27, half: 40, at: [-0.60, 0.50] }, binary: { right: -15, up: 17, half: 31, at: [-0.46, 0.50] } };

// Systems whose far sky is the panorama rendered in Blender (./assets/sky-N.jpg). None by default: set side by
// side, none was clearly better than the painted nebula from every view. To try them all: new Set([0, 1, 2, 3]).
const PANORAMAS = new Set([]);

const TIERS = {
  high: { dpr: 2, samples: 4, bloom: 1, points: 1, sky: 4096, hole: 2048, map: 1536 },
  medium: { dpr: 1.5, samples: 2, bloom: 0.5, points: 0.5, sky: 2048, hole: 1280, map: 1024 },
  low: { dpr: 1, samples: 0, bloom: 0, points: 0.22, sky: 2048, hole: 1024, map: 1024 },
};
const TIER_ORDER = ['high', 'medium', 'low'];
const FPS_CAP = { bridge: 60, focus: 30, dim: 15 };

const MAXN = 8, SEG = 120;                // most planets; route samples per leg
const ROUTE = (MAXN + 2) * SEG + 1;       // one extra leg before the gate and one after the finish
const TRAIL_N = 56, ROAD_W = 0.95;
const FOV = 42, CHASE_FOV = 46;
const TAU = Math.PI * 2, DEG = Math.PI / 180;
const BRIDGE_RIDER = 2.6;         // the rider is drawn larger in the wide shot, so they can be found
const CHASE_RIDER = 1.12;
const SPREAD = 2.5;               // how far apart the planets stand, against their first, tighter layout
const SUN_AWAY = 4;               // and how many times further off the sun hangs
const CLOSEST = 13, ZOOM_FAR = 4,   // nearest the user can come to the road, in world units; farthest, in default distances
   PITCH_LOW = -15 * DEG, PITCH_HIGH = 80 * DEG;
const STEER = 13;                 // damping rate of the camera controls: about 0.08 s behind the hand
const BAY = { x: 2.7, top: 4.3, deep: 11.4, lip: -1.0 };          // the carrier's hangar, in its own space
const WHEEL_R = 0.34;

// ---------- helpers ----------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ease = (t) => { const k = clamp(t, 0, 1); return k * k * k * (k * (6 * k - 15) + 10); };
const outCubic = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const bump = (t, at, rise, fall) => (t < at ? Math.exp(-(((at - t) / rise) ** 2)) : Math.exp(-(((t - at) / fall) ** 2)));
const lin = (hex) => new THREE.Color(hex);

// Seeded random (mulberry32), so a system looks the same on every redraw.
function seeded(seed) {
  let a = (seed * 7919 + 1013) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Turn whatever the caller sent into a complete, safe state with 4 to 8 stages.
function normalise(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(s.stages) && s.stages.length ? s.stages.slice(0, MAXN) : Array(6).fill(null);
  while (list.length < 4) list.push(null);
  const stages = list.map((st) => {
    const { done, type, lane } = st && typeof st === 'object' ? st : {};
    const at = TYPES.indexOf(type);
    return { done: !!done, type: at >= 0 ? at : done ? 1 : UNKNOWN, lane: LANES.has(lane) ? lane : 'work' };
  });
  const open = stages.findIndex((st) => !st.done);
  const position = Number.isFinite(s.position) ? s.position : open < 0 ? stages.length : open;
  return {
    stages, position: clamp(position, 0, stages.length), focusing: !!s.focusing,
    systemIndex: Number.isFinite(s.systemIndex) ? ((Math.trunc(s.systemIndex) % 4) + 4) % 4 : 0,
    trail: TRAILS.has(s.trail) ? s.trail : 'yellow',
    lap: Number.isFinite(s.lap) ? clamp(Math.trunc(s.lap), 0, 1e6) : 0,          // how often all four systems have been toured
  };
}

function lookOf(systemIndex) {
  const look = LOOKS[systemIndex];
  return { ...look, star: lin(look.star), a: lin(look.a), b: lin(look.b) };
}

// ---------- shaders ----------

const NOISE = /* glsl */`
  float h31(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float vn(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f*f*f*(f*(f*6.-15.)+10.);
    return mix(mix(mix(h31(i), h31(i+vec3(1,0,0)), f.x), mix(h31(i+vec3(0,1,0)), h31(i+vec3(1,1,0)), f.x), f.y),
               mix(mix(h31(i+vec3(0,0,1)), h31(i+vec3(1,0,1)), f.x), mix(h31(i+vec3(0,1,1)), h31(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  const mat3 ROT = mat3(0., 1.6, 1.2, -1.6, .72, -.96, -1.2, -.96, 1.28);`;

const FBM = /* glsl */`
  float fbm(vec3 p, int n){
    float a = .5, s = 0., w = 0.;
    for (int i = 0; i < 8; i++) { if (i >= n) break; s += a * vn(p); w += a; a *= .5; p = ROT * p + 7.1; }
    return s / w;
  }
  float ridged(vec3 p, int n){
    float a = .5, s = 0., w = 0., prev = 1.;
    for (int i = 0; i < 8; i++) {
      if (i >= n) break;
      float r = 1. - abs(vn(p) * 2. - 1.); r *= r;
      s += a * r * prev; w += a; prev = r; a *= .52; p = ROT * p + 3.7;
    }
    return s / w;
  }`;

const QUAD_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`;

// Direction on the unit sphere for an equirect uv, matching SphereGeometry's uv layout.
const EQUIRECT = /* glsl */`
  vec3 dirOf(vec2 uv){
    float p = uv.x * 6.2831853, t = (1. - uv.y) * 3.14159265;
    return vec3(-cos(p) * sin(t), cos(t), sin(p) * sin(t));
  }`;

const NEBULA_FS = /* glsl */`
  varying vec2 vUv; uniform vec3 uA, uB, uStar, uAxis, uOff; uniform float uDensity, uScale;
  ${NOISE}${FBM}${EQUIRECT}
  void main(){
    vec3 d = dirOf(vUv), p = d * uScale + uOff;
    vec3 q = vec3(fbm(p, 5), fbm(p + 5.2, 5), fbm(p + 9.7, 5));
    float f = fbm(p * 1.35 + q * 2.6, 8);
    float g = fbm(p * 2.1 - q * 1.7 + 3.3, 6);
    float lat = dot(d, uAxis) + (q.x - .5) * .9;
    float band = exp(-lat * lat * 3.6);
    float cloud = smoothstep(.40, .68, f) * (band + .16);
    float lanes = smoothstep(.26, .62, ridged(p * 1.7 + q * 1.4, 6));      // dark dust lanes
    float wisps = pow(smoothstep(.50, .80, f * .7 + g * .45), 2.);
    vec3 tint = mix(uA, uB, smoothstep(.38, .62, q.y + (g - .5) * .5));
    vec3 col = vec3(.0030, .0026, .0125) * (1. + band * .8);
    col += tint * cloud * (.10 + .95 * f * f) * mix(1., .14, lanes);
    col += mix(tint, vec3(1.), .28) * wisps * band * .42 * (1. - lanes * .7);
    col += uStar * pow(smoothstep(.48, .74, g), 3.) * band * .20;
    float plane = exp(-pow(dot(d, uAxis) + (q.y - .5) * .25, 2.) * 26.);          // the galactic plane, thick with faint suns
    col += mix(vec3(.55, .60, .95), uStar, .35) * plane * (.018 + .10 * f * g) * mix(1., .25, lanes);
    vec3 cell = floor(d * 420.), at = fract(d * 420.) - .5; float pick = h31(cell);
    col += step(1. - .012 - plane * .10, pick) * smoothstep(.45, .0, length(at)) * mix(vec3(.7, .8, 1.), vec3(1., .8, .6), h31(cell + 9.)) * (.05 + .5 * h31(cell + 5.)) * (1. - lanes * .6);
    gl_FragColor = vec4(col * uDensity, 1.);
  }`;

// Nearer gas, drawn on shells inside the backdrop so that it slides against it as the camera moves.
// Premultiplied: rgb is glow, a is how much of what lies behind the dust hides.
const WISP_FS = /* glsl */`
  varying vec2 vUv; uniform vec3 uA, uB, uAxis, uOff; uniform float uScale;
  ${NOISE}${FBM}${EQUIRECT}
  void main(){
    vec3 d = dirOf(vUv), p = d * uScale * 1.7 + uOff + 31.;
    vec3 q = vec3(fbm(p, 4), fbm(p + 7.7, 4), fbm(p + 3.1, 4)) - .5;
    float f = fbm(p + q * 3.4, 7), r = ridged(p * .9 + q * 2.2, 6), lat = dot(d, uAxis) + q.x * 1.1, band = .2 + .8 * exp(-lat * lat * 4.);
    float dust = smoothstep(.50, .74, f) * band, thread = pow(smoothstep(.45, .95, r), 2.) * smoothstep(.38, .62, f) * band;
    vec3 glow = mix(uB, uA, smoothstep(-.12, .12, q.z)) * thread * .26 + mix(uA, uB, .5) * dust * .018;
    gl_FragColor = vec4(glow, dust * .62);
  }`;

// ---------- the gateway, and the sun behind the system ----------

// Light bent round a black hole, traced once into a texture holding four views of the disc, from nearly
// edge-on to nearly face-on. For every pixel: where its ray first (uHit 0) or next (uHit 1) meets the disc,
// premultiplied by whether it does. a = the ray fell in.
const HOLE_EXT = 13, HOLE_TILTS = [7, 21, 43, 72];
const HOLE_BAKE_FS = /* glsl */`
  varying vec2 vUv; uniform int uHit;
  void main(){
    vec2 cell = floor(vUv * 2.), p = (fract(vUv * 2.) * 2. - 1.) * float(${HOLE_EXT});
    float tilt = radians(cell.y < .5 ? (cell.x < .5 ? ${HOLE_TILTS[0]}. : ${HOLE_TILTS[1]}.) : (cell.x < .5 ? ${HOLE_TILTS[2]}. : ${HOLE_TILTS[3]}.)), si = sin(tilt), co = cos(tilt);
    vec3 pos = vec3(0., si, co) * 34. + vec3(1., 0., 0.) * p.x + vec3(0., co, -si) * p.y, vel = -vec3(0., si, co);
    float h2 = dot(cross(pos, vel), cross(pos, vel)), fell = 0.; int seen = 0; vec3 hit = vec3(0.);
    for (int i = 0; i < 300; i++) {
      float r = length(pos); if (r < 1.02) { fell = 1.; break; }
      if (r > 36. && dot(pos, vel) > 0.) break;
      float dt = clamp(r * .055, .03, 1.2);
      vec3 half1 = vel - 1.5 * h2 * pos / (r * r * r * r * r) * dt * .5, to = pos + half1 * dt; float r2 = length(to);
      vel = half1 - 1.5 * h2 * to / (r2 * r2 * r2 * r2 * r2) * dt * .5;
      if (pos.y * to.y < 0.) {
        vec3 c = mix(pos, to, pos.y / (pos.y - to.y)); float rc = length(c);
        if (rc > 2.2 && rc < 13.) { if (seen == uHit) { hit = vec3(c.xz, 1.); seen = 9; if (uHit == 0) break; } else seen++; }
      }
      pos = to;
    }
    gl_FragColor = vec4(hit, fell);
  }`;

const GLARE_FS = /* glsl */`
  uniform vec3 uCol; uniform float uPower; varying vec2 vP;
  void main(){ float d = length(vP); gl_FragColor = vec4(uCol * (exp(-d * 7.) * .34 + exp(-d * 2.6) * .045) * smoothstep(1., .55, d) * uPower, 1.); }`;
const BODY_VS = /* glsl */`
  varying vec2 vP; void main(){ vP = position.xy * 2.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
const BODY_HEAD = /* glsl */`
  uniform vec3 uCol, uA, uB; uniform float uTime, uPower; uniform sampler2D uNoise; varying vec2 vP;
  float tx(vec2 p){ return textureLod(uNoise, p, 0.).r; }
  float flow(vec2 p, float t){ return tx(p + vec2(t, 0.)) * .55 + tx(p * 2. + vec2(-t * .7, t * .4)) * .30 + tx(p * 5. + vec2(t * 1.3, 0.)) * .15; }`;
const BODY_FS = {
  // The limb of a giant star, most of it out of frame.
  giant: /* glsl */`${BODY_HEAD}
    void main(){
      vec2 p = vP * 1.42; float d = length(p), o = max(d - 1., 0.), a = atan(p.y, p.x) / 6.2831853; vec3 col = vec3(0.);
      float z = sqrt(max(0., 1. - d * d)); vec2 s = p / (1. + z);
      float g1 = flow(s * 1.1 + 3., uTime * .0016), g2 = flow(s * 5.4 + g1 * .45, -uTime * .003), g3 = tx(s * 21. + g2 * .35), g = g1 * .30 + g2 * .46 + g3 * .24;
      float cells = smoothstep(.25, .75, g), spot = smoothstep(.30, .20, g1), vein = pow(1. - abs(g2 * 2. - 1.), 9.);
      vec3 deep = uCol * uCol * .46 + uCol * .10, disc = mix(deep, mix(uCol, vec3(1.), .12) * .78, smoothstep(-.15, .85, cells));
      disc += mix(uCol, vec3(1.), .35) * (vein * .22 + pow(cells, 6.) * .40); disc *= (1. - spot * .55) * mix(.55, 1.08, pow(z, .5)); disc += uCol * pow(1. - z, 4.) * 1.25 + mix(uCol, vec3(1.), .5) * pow(1. - z, 14.) * .7;
      float fil = tx(vec2(a * 9., o * 1.6 - uTime * .0012)), fil2 = tx(vec2(a * 23. + fil * .4, o * 4. + uTime * .002)), tall = tx(vec2(a * 6., .3));
      float arcs = smoothstep(.52, .80, fil * .6 + fil2 * .4) * exp(-o * mix(34., 9., smoothstep(.45, .75, tall)));
      vec3 air = uCol * (exp(-o * 26.) * .75 + exp(-o * 6.) * .26 * (.6 + .8 * fil) + exp(-o * 2.2) * .07) + mix(uCol * uCol, uCol, .5) * arcs * 1.5;
      float in1 = smoothstep(1.002, .998, d), edge = smoothstep(1., .80, length(vP)); col = mix(air, disc, in1);
      float alpha = max(in1, clamp(arcs, 0., .7)) * edge; gl_FragColor = vec4(col * edge * uPower, alpha);
    }`,
  // Two stars, the larger being drawn out into the smaller one's disc.
  binary: /* glsl */`${BODY_HEAD}
    vec4 sun(vec2 p, float r, vec3 c, float seed){
      float d = length(p) / r, o = max(d - 1., 0.), z = sqrt(max(0., 1. - d * d)), a = atan(p.y, p.x) / 6.2831853; vec2 s = p / r / (1. + z);
      float g0 = flow(s * .8 + seed, uTime * .002), g = g0 * .45 + flow(s * 2.6 + g0 * .5 + seed, -uTime * .003) * .35 + tx(s * 9. + g0) * .20, k = smoothstep(.25, .75, g);
      vec3 disc = mix(c * c * c * .35, c * .66, k * k * 1.3) + mix(c, vec3(1.), .4) * pow(k, 5.) * .5; disc = disc * mix(.6, 1., pow(z, .5)) + c * pow(1. - z, 3.) * 1.1;
      float ray = tx(vec2(a * 7. + seed, o * .30 - uTime * .0015)); vec3 air = c * (exp(-o * 9.) * .7 + exp(-o * 2.4) * .30 * (.5 + ray) + exp(-o * .8) * .06);
      float i = smoothstep(1.01, .99, d); return vec4(mix(air, disc, i), i);
    }
    void main(){
      vec3 blue = mix(vec3(.35, .62, 1.), uCol.brg, .15); vec2 c1 = vec2(-.20, .03), c2 = vec2(.50, -.12);
      vec4 A = sun(vP - c1, .30, uCol, 2.), B = sun(vP - c2, .075, blue, 5.);
      vec2 q = vP - c2; q = mat2(.94, .34, -.34, .94) * q; q.y *= 3.6; float r = length(q), an = atan(q.y, q.x) / 6.2831853;
      float n = flow(vec2(an * 2. + log(r + .02) * .9 - uTime * .010, r * 1.4), 0.), ring = smoothstep(.10, .14, r) * exp(-max(r - .14, 0.) * 9.) * (.35 + 1.5 * smoothstep(.35, .7, n));
      float t = clamp((vP.x + .02) / .48, 0., 1.); float mid = mix(.05, -.115, t) + sin(t * 3.1416) * .085, w = mix(.055, .012, t);
      float stream = exp(-pow((vP.y - mid) / w, 2.)) * smoothstep(0., .12, t) * smoothstep(1., .9, t) * (.35 + 1.3 * smoothstep(.35, .7, tx(vec2(vP.x * 1.6 - uTime * .012, vP.y * 7.))));
      float front = step(q.y, 0.); vec3 dc = mix(blue, vec3(1.), .4) * ring * 1.1;
      vec3 col = A.rgb * (1. - B.a) + B.rgb * (1. - front * min(1., ring)) + dc * (1. - B.a * (1. - front)) + mix(uCol, blue, t) * stream * .75;
      float edge = smoothstep(1., .72, length(vP)); gl_FragColor = vec4(col * edge * uPower, max(max(A.a, B.a), clamp(ring + stream * .5, 0., .85)) * edge);
    }`,
};

// The gateway: a black hole with a bright disc, Doppler-brightened on the side turning towards us, a thin
// photon ring, and the sky behind pulled into arcs. A quad that faces the camera, turned to keep its disc level.
const HOLE_VS = /* glsl */`
  varying vec2 vP; varying vec3 vC, vX, vY; void main(){ vP = position.xy * 2.; vC = modelMatrix[3].xyz; vX = modelMatrix[0].xyz * .5; vY = modelMatrix[1].xyz * .5;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
const HOLE_FS = /* glsl */`${BODY_HEAD}
    uniform sampler2D uHitA, uHitB, uSky; uniform vec2 uView; uniform float uFlip; varying vec3 vC, vX, vY;
    vec2 pane(vec2 uv, float k){ return (clamp(uv, .002, .998) + vec2(mod(k, 2.), floor(k * .5))) * .5; }
    vec2 skyUv(vec3 d){ return vec2(fract(atan(d.z, -d.x) / 6.2831853), 1. - acos(clamp(d.y, -1., 1.)) / 3.14159265); }
    float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    vec4 disc(vec4 s){
      if (s.z < .004) return vec4(0.);
      vec2 h = s.xy / s.z; float r = length(h), a = atan(h.y, h.x) / 6.2831853;
      float speed = .55 * pow(3. / r, 1.5), d1 = fract(uTime * .012), d2 = fract(uTime * .012 + .5), span = 80. * speed * .16;
      vec2 u1 = vec2(a * 2. + (d1 - .5) * span, r * .115), u2 = vec2(a * 2. + (d2 - .5) * span + .37, r * .115 + .43);
      float n = mix(flow(u1, 0.), flow(u2, 0.), abs(d1 - .5) * 2.);
      float fine = tx(vec2(a * 3., r * .62)), rim = smoothstep(2.75, 3.25, r) * (1. - smoothstep(6.2, 12., r));
      float dens = rim * (.30 + 1.5 * smoothstep(.30, .72, n)) * (.62 + .6 * fine), heat = pow(3. / r, 1.5);
      float turn = 1. + .52 * (h.x / r) * pow(3. / r, .4); turn = turn * turn * turn;
      vec3 c = mix(uCol * uCol * vec3(1., .55, .45) * .8, uCol, smoothstep(.12, .55, heat)); c = mix(c, vec3(1., .96, .90), smoothstep(.55, 1.1, heat * (.7 + .3 * turn)) * .8);
      return vec4(c * dens * min(turn, 2.1) * (.17 + .78 * heat), clamp(dens * 1.3, 0., 1.)) * smoothstep(0., .6, s.z);
    }
    void main(){
      vec2 p = vP * float(${HOLE_EXT}); float b = length(p); vec2 uv = vP * .5 + .5;
      uv.y = uFlip > 0. ? uv.y : 1. - uv.y; float k = floor(uView.x), m = uView.y;
      vec4 a = disc(textureLod(uHitA, pane(uv, k), 0.)), c = disc(textureLod(uHitB, pane(uv, k), 0.));
      if (m > .01) { a = mix(a, disc(textureLod(uHitA, pane(uv, k + 1.), 0.)), m); c = mix(c, disc(textureLod(uHitB, pane(uv, k + 1.), 0.)), m); }
      float fell = smoothstep(2.62, 2.54, b), bend = 1. - 20. / max(b * b, 1.), blend = 1. - smoothstep(4.2, 8.5, b);
      vec2 src = p * bend; vec3 sky = vec3(0.);
      vec3 dir = normalize(vC + (vX * src.x + vY * src.y) / float(${HOLE_EXT}) - cameraPosition);
      sky = textureLod(uSky, skyUv(dir), 0.).rgb * 1.15;
      vec2 g = src * 2.6, id = floor(g), f = fract(g) - .5; float s = hash(id); vec2 o = (vec2(hash(id + 3.1), hash(id + 7.7)) - .5) * .7;
      vec2 radial = p / max(b, .01), dv = f - o; float stretch = 1. + 5. * exp(-abs(b - 4.6) * .9);
      float across = dot(dv, radial), along = dot(dv, vec2(-radial.y, radial.x)) / stretch;
      sky += step(.62, s) * exp(-(across * across + along * along) * mix(2600., 700., s)) * (.3 + 1.5 * hash(id + 1.)) * mix(vec3(.8, .88, 1.), uCol, .3);
      sky *= 1. - fell;
      float ring = exp(-pow((b - 2.63) / .045, 2.)) * 1.7 + exp(-max(b - 2.6, 0.) * 3.2) * .16 * step(2.6, b);
      vec3 col = sky * (1. - c.a) + c.rgb * .8; col += mix(uCol, vec3(1.), .6) * ring * (1. - a.a); col = col * (1. - a.a) + a.rgb;
      col += uCol * (exp(-abs(p.y) * .55) * exp(-b * b * .012) * .10) * (1. - fell);
      float alpha = max(blend, max(a.a, c.a)); gl_FragColor = vec4(col * alpha * uPower, alpha);
    }`;


// Distant spiral galaxies, one instanced quad each.
const GALAXY_VS = /* glsl */`
  attribute vec4 aSeed; varying vec2 vP; varying vec4 vS;
  void main(){ vP = position.xy * 2.; vS = aSeed; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.); }`;
const GALAXY_FS = /* glsl */`
  uniform vec3 uA, uB; varying vec2 vP; varying vec4 vS;
  ${NOISE}
  void main(){
    float r = length(vP), a = atan(vP.y, vP.x), arm = .5 + .5 * cos(a * 2. - log(r + .04) * mix(3.5, 6., vS.x) + vS.y * 6.);
    float n = vn(vec3(vP * 9., vS.z * 40.)), disc = exp(-r * 4.2) * (.25 + 1.1 * pow(arm, 2.2) * (.5 + n)), core = exp(-r * r * 90.) * 1.1 + exp(-r * 11.) * .6;
    gl_FragColor = vec4((mix(mix(uA, uB, vS.z), vec3(.8, .85, 1.), .55) * disc * .55 + vec3(1., .86, .66) * core) * smoothstep(1., .7, r) * (.35 + .5 * vS.w), 1.);
  }`;

// Shipping lanes far below and behind: lights that crawl along straight lines.
const TRAFFIC_VS = /* glsl */`
  attribute vec3 aGo; attribute vec4 aSeed; uniform float uTime, uPx; varying vec3 vCol;
  void main(){
    float k = fract(aSeed.x + uTime * (.004 + .006 * aSeed.y)); vec4 v = modelViewMatrix * vec4(position + aGo * (k - .5), 1.);
    gl_Position = projectionMatrix * v; gl_PointSize = (1.6 + 1.4 * aSeed.z) * uPx;
    vCol = mix(vec3(1., .72, .42), vec3(.55, .85, 1.), step(.5, aSeed.w)) * smoothstep(0., .1, k) * smoothstep(1., .9, k) * smoothstep(280., 480., -v.z) * .8;
  }`;
const COMET_VS = /* glsl */`
  uniform vec3 uHead, uTail; uniform float uW; varying vec2 vP;
  void main(){ vP = vec2(position.x + .5, position.y * 2.); vec4 a = modelViewMatrix * vec4(uHead, 1.), b = modelViewMatrix * vec4(uTail, 1.), v = mix(a, b, vP.x);
    vec3 s = normalize(cross(b.xyz - a.xyz, v.xyz)); v.xyz += s * vP.y * uW * (.35 + vP.x); gl_Position = projectionMatrix * v; }`;
const COMET_FS = /* glsl */`
  uniform float uPower; uniform vec3 uCol; varying vec2 vP;
  void main(){ float e = exp(-vP.y * vP.y * 7.), head = exp(-vP.x * 60.) * exp(-vP.y * vP.y * 30.);
    gl_FragColor = vec4((mix(vec3(.8, .9, 1.), uCol, vP.x) * e * pow(1. - vP.x, 2.2) * .55 + head * 2.) * uPower, 1.); }`;

// Planet surface. rgb = object-space normal scaled by (1 + height); a = settlement lights.
const SURFACE_FS = /* glsl */`
  varying vec2 vUv; uniform vec3 uOff; uniform int uType; uniform float uBands;
  ${NOISE}${FBM}${EQUIRECT}
  float crater(vec3 p){
    vec3 i = floor(p), f = fract(p); float h = 0.;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
      vec3 g = vec3(x, y, z), c = g + .5 + .7 * (vec3(h31(i+g), h31(i+g+17.), h31(i+g+41.)) - .5);
      float r = .2 + .26 * h31(i + g + 71.), d = length(c - f) / r;
      h += smoothstep(1.25, 1., d) * smoothstep(.7, 1., d) * .5 - smoothstep(.95, .3, d) * .55;
    }
    return h;
  }
  float height(vec3 d){
    vec3 p = d + uOff;
    if (uType == 0) {
      float w = fbm(vec3(p.x * 1.6, p.y * 5., p.z * 1.6), 5), w2 = fbm(vec3(p.x * 4., p.y * 13., p.z * 4.) + w * 3., 5);
      float y = d.y * uBands + (w - .5) * 2.1 + (w2 - .5) * .9;
      return .5 + .33 * sin(y) + .17 * sin(y * 2.7 + 1.3 + w2 * 2.) + (w2 - .5) * .35;
    }
    if (uType == 4 || uType == 5) {                                       // gas: rolling waves, or great storms
      float w = fbm(vec3(p.x * 1.5, p.y * 3.2, p.z * 1.5), 5), v = fbm(p * 3.4 + w * 2.6, 6);
      float y = d.y * uBands * (uType == 4 ? 1.35 : .72) + (uType == 4 ? sin(atan(d.z, d.x) * 7. + w * 9.) * .85 : 0.) + (w - .5) * 3.4 + (v - .5) * (uType == 4 ? 1.2 : 2.4);
      float storms = 0.;
      if (uType == 5) for (int i = 0; i < 5; i++) {
        float k = float(i), a = h31(vec3(k, 3., 7.) + uOff) * 6.28, l = (h31(vec3(k, 9., 1.) + uOff) - .5) * 1.3; vec3 c = vec3(cos(a) * cos(l), sin(l), sin(a) * cos(l)), e = cross(vec3(0., 1., 0.), c), u = cross(c, normalize(e));
        vec2 q = vec2(dot(d, normalize(e)), dot(d, u) * 1.75) / (i == 0 ? .46 : .10 + .13 * h31(vec3(k, 5., 5.) + uOff)); float r = length(q) + step(dot(d, c), 0.) * 9.;
        y = mix(y, 5.5 - r * 4.5 + sin(atan(q.y, q.x) * 2. + r * 9. + v * 3.) * .8, smoothstep(1.25, .75, r)); storms = max(storms, smoothstep(.85, .1, r));
      }
      return clamp(.5 + .34 * sin(y) + .14 * sin(y * 2.9 + v * 3.) + (v - .5) * .4 + storms * .22, 0., 1.);
    }
    if (uType == 6) {                                                     // a smooth crust split by long cracks
      vec3 q = p * 1.25 + (fbm(p * 1.4, 4) - .5) * 1.5; float a = abs(vn(q) - .5), b2 = abs(vn(q * 2.3 + 7.) - .5), c = abs(vn(q * 5.1 + 3.) - .5);
      return clamp((.52 + .42 * (fbm(p * 2.4, 5) - .5) * 1.6) * mix(.12, 1., smoothstep(.0, .035, a)) * mix(.35, 1., smoothstep(.0, .045, b2)) * mix(.75, 1., smoothstep(0., .06, c)), 0., 1.);
    }
    if (uType == 1) return smoothstep(.22, .78, fbm(p * 1.9 + fbm(p * 1.2, 3) * 1.2, 5));
    if (uType == 2) return clamp(ridged(p * 1.55 + fbm(p * 2., 3) * .7, 8) * 1.25 + crater(p * 2.6) * .16, 0., 1.);
    return clamp(fbm(p * 1.7 + fbm(p, 3), 6) * 1.5 - .25, 0., 1.);
  }
  void main(){
    vec3 d = dirOf(vUv);
    vec3 t = normalize(cross(abs(d.y) > .95 ? vec3(1,0,0) : vec3(0,1,0), d)), b = cross(d, t);
    float e = .006, h = height(d);
    float k = uType == 0 || uType > 3 && uType < 6 ? .014 : uType == 1 ? .16 : uType == 2 ? .2 : uType == 6 ? .045 : .1;
    float hx = height(normalize(d + t * e)) - h, hy = height(normalize(d + b * e)) - h;
    vec3 n = normalize(d - (t * hx + b * hy) / e * k);
    float net = 1. - abs(vn((d + uOff) * 11.) * 2. - 1.), town = vn((d + uOff) * 90.);
    float lights = smoothstep(.72, .98, net) * smoothstep(.45, .9, town) * smoothstep(.3, .6, fbm((d + uOff) * 3., 3));
    gl_FragColor = vec4(n * (1. + clamp(h, 0., 1.)), lights);
  }`;

// Tiling noise and a cloud deck, each baked once and shared.
const TILE_FS = /* glsl */`
  varying vec2 vUv; float h(vec2 p, float n){ p = mod(p, n); vec3 q = fract(vec3(p.xyx + n * .37) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float v(vec2 p, float n){ vec2 i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h(i, n), h(i + vec2(1,0), n), f.x), mix(h(i + vec2(0,1), n), h(i + 1., n), f.x), f.y); }
  void main(){ float s = 0., a = .5, n = 6.; for (int i = 0; i < 6; i++) { s += a * v(vUv * n, n); a *= .52; n *= 2.; } gl_FragColor = vec4(vec3(clamp((s / 1.02 - .5) * 1.5 + .5, 0., 1.)), 1.); }`;
const CLOUDS_FS = /* glsl */`
  varying vec2 vUv; ${NOISE}${FBM}${EQUIRECT}
  void main(){ vec3 d = dirOf(vUv), p = d * vec3(2.2, 3.6, 2.2); vec3 q = vec3(fbm(p, 5), fbm(p + 4.4, 5), fbm(p + 8.8, 5)); gl_FragColor = vec4(vec3(clamp((fbm(p * 1.3 + q * 2.4, 7) - .5) * 1.7 + .5, 0., 1.)), 1.); }`;

const PLANET_VS = /* glsl */`
  uniform sampler2D uMap; uniform float uRelief;
  varying vec2 vUv; varying vec3 vW, vO;
  void main(){
    vUv = uv; vO = position;
    float h = length(textureLod(uMap, uv, 1.).rgb) - 1.;
    vec4 w = modelMatrix * vec4(position * (1. + uRelief * (h - .4)), 1.);
    vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const PLANET_FS = /* glsl */`
  uniform sampler2D uMap; uniform mat4 modelMatrix;
  uniform vec3 uLane, uAccent, uStarCol, uSun, uFrom; uniform float uReveal, uTime, uLive, uCloud, uGain; uniform int uType, uTheme; uniform sampler2D uClouds; uniform vec4 uRing; uniform vec2 uRingR; uniform vec3 uAt;
  varying vec2 vUv; varying vec3 vW, vO;
  void main(){
    vec4 s = texture2D(uMap, vUv);
    float h = clamp(length(s.rgb) - 1., 0., 1.);
    mat3 R = mat3(modelMatrix);
    vec3 n = normalize(R * s.rgb), g = normalize(R * vO), L = normalize(uSun - vW), V = normalize(cameraPosition - vW);
    float ndl = dot(n, L), base = dot(g, L), day = smoothstep(-.25, .85, ndl) * smoothstep(-.35, .12, base);
    float fres = pow(1. - clamp(dot(g, V), 0., 1.), 3.2), fill = .5 + .5 * dot(n, V);
    float hang = dot(L, uRing.xyz), far = dot(uAt - vW, uRing.xyz) / (abs(hang) < .02 ? .02 : hang), across = length(vW + L * far - uAt);        // shadow of the rings
    float veil = uRing.w * step(0., far) * smoothstep(uRingR.x, uRingR.x * 1.03, across) * smoothstep(uRingR.y, uRingR.y * .96, across); day *= 1. - .68 * veil;

    // Undiscovered: a dim survey hologram, all contour lines and scan sweep.
    float c = h * 6.5, line = 1. - smoothstep(0., 1.4, abs(fract(c) - .5) / max(fwidth(c), .0005));
    line *= 1. - smoothstep(.35, .9, fwidth(c));
    float sweep = pow(.5 + .5 * sin(vO.y * 3. - uTime * .7), 24.);
    vec3 cold = mix(vec3(.018, .018, .070), vec3(.070, .068, .20), h) * (.20 + 1.5 * day) * (.35 + .65 * fill);
    vec2 gr = abs(fract(vUv * vec2(24., 12.)) - .5), gw = fwidth(vUv * vec2(24., 12.)) * 1.1;
    float grid = max(smoothstep(.5 - gw.x, .5, gr.x) * step(gw.x, .25), smoothstep(.5 - gw.y, .5, gr.y)) * (1. - smoothstep(.03, .10, gw.y));
    cold += vec3(.10, .16, .42) * grid * (.18 + .25 * day);
    cold += vec3(.20, .22, .62) * line * (.12 + .32 * day + uLive * .35) + vec3(.16, .30, .60) * sweep * (.25 + .5 * line);
    cold += vec3(.22, .26, .75) * fres * (.55 + uLive * .5);
    float front = (dot(g, uFrom) * -.5 + .5) * .86 + h * .14;
    vec3 col = cold;
    if (uReveal > .001) {
      vec3 dark = mix(uLane * uLane, uAccent, .35) * .30, pale = mix(uLane, vec3(1.), .34), alb, hot = vec3(0.); float gloss = 0.;
      if (uTheme == 2) {                                                    // ice: white crust over deep coloured cracks
        vec3 deep = mix(uLane * uLane * .55, vec3(.03, .10, .22), .45), snow = mix(vec3(.80, .90, 1.), uLane, uType == 0 ? .42 : .30);
        alb = mix(deep, uLane * .75, smoothstep(.04, .34, h)); alb = mix(alb, snow, smoothstep(uType == 2 ? .42 : .30, uType == 2 ? .60 : .62, h)); gloss = uType == 0 ? .7 : .8 * smoothstep(.36, .12, h);
      } else if (uTheme == 3) {                                             // molten: black rock, light in the low places
        alb = mix(vec3(.030, .022, .026), mix(vec3(.10, .07, .07), uLane, .16), smoothstep(.3, .9, h));
        float flowing = .75 + .25 * sin(uTime * .35 + h * 40. + vO.x * 7.), low = uType == 2 ? smoothstep(.34, .10, h) : uType == 1 ? smoothstep(.34, .06, h) : smoothstep(.36, .10, h);
        hot = (mix(uLane, vec3(1., .42, .10), .28) * low * 1.05 + mix(uLane, vec3(1.), .55) * low * low * low * .8) * flowing + uLane * .16 * smoothstep(.55, .25, h);
      } else if (uTheme == 1 || uType == 0) {
        alb = mix(dark, uLane * .85, smoothstep(.12, .52, h));
        alb = mix(alb, pale, smoothstep(.62, .95, h) * .8);
        alb = mix(alb, uAccent * .8, smoothstep(.30, .22, abs(h - .42)) * .22);
      } else if (uType == 1) {
        float t = h * 6., st = (floor(t) + smoothstep(.0, .22, fract(t))) / 6.;
        alb = mix(dark, uLane * .9, st); alb = mix(alb, pale, smoothstep(.72, .95, st) * .75);
        float sea = smoothstep(.20, .14, h); alb = mix(alb, uAccent * .16, sea); gloss = sea;
      } else {
        float cap = smoothstep(.58, .70, h + .10 * abs(vO.y)) + smoothstep(.80, .90, abs(vO.y) + (h - .5) * .35);
        alb = mix(dark * .7, uLane * .8, smoothstep(.10, .60, h));
        alb = mix(alb, mix(vec3(.90), uLane, .22), clamp(cap, 0., 1.) * .92);
      }
      vec3 sun = mix(vec3(1.), uStarCol, .30), hv = normalize(L + V);
      float shade = uCloud * smoothstep(.46, .72, texture2D(uClouds, vUv + vec2(uTime * .0011 + .006, .004)).r); day *= 1. - .55 * shade;
      float dusk = exp(-pow((base + .02) * 5.5, 2.));                                   // warm light along the terminator
      vec3 lit = alb * (day * 1.45 * sun + .19 * fill * fill + uStarCol * dusk * .16) + pale * gloss * pow(max(dot(n, hv), 0.), 60.) * day * 1.6;
      lit += mix(uLane, vec3(1., .85, .6), .35) * s.a * (1. - smoothstep(-.28, .08, base)) * 1.4 * (1. - shade * .7);   // settlements on the night side
      lit += uLane * (.030 + fres * (.20 + 1.15 * smoothstep(-.35, .6, base)));
      lit = (lit + hot) * uGain; float on = smoothstep(0., .05, uReveal * 1.1 - front), edge = exp(-abs(uReveal * 1.1 - front) * 26.);
      col = mix(cold, lit, on) + mix(uLane, vec3(1.), .4) * edge * 2.6 * step(uReveal, .995);
    }
    gl_FragColor = vec4(col, 1.);
  }`;

// Cloud deck, floating just off the surface, with an aurora over the dark pole of mountain worlds.
const CLOUD_VS = /* glsl */`
  varying vec2 vUv; varying vec3 vW, vO; void main(){ vUv = uv; vO = position; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const CLOUD_FS = /* glsl */`
  uniform sampler2D uClouds; uniform vec3 uLane, uAccent, uStarCol, uSun, uAt; uniform float uReveal, uTime, uCloud, uGain; uniform int uType; varying vec2 vUv; varying vec3 vW, vO;
  void main(){
    vec3 g = normalize(vW - uAt), L = normalize(uSun - vW), V = normalize(cameraPosition - vW); float base = dot(g, L);
    vec2 uv = vUv + vec2(uTime * .0011, 0.); float c = smoothstep(.46, .74, texture2D(uClouds, uv).r), up = texture2D(uClouds, uv + vec2(.004, .003)).r;
    float relief = clamp(1. + (texture2D(uClouds, uv).r - up) * 7., .5, 1.5), day = smoothstep(-.12, .75, base), dusk = exp(-pow((base + .02) * 5., 2.));
    vec3 col = mix(vec3(1.), uLane, .18) * (day * relief * .60 + .02) + uStarCol * dusk * .16; float alpha = c * uCloud * uReveal;
    vec3 add = vec3(0.);
    if (uType == 2) {
      float a = atan(vO.z, vO.x), curl = sin(a * 5. + uTime * .13) * .05 + sin(a * 11. - uTime * .21) * .025, at = abs(vO.y) - .80 - curl;
      float rays = .55 + .45 * sin(a * 46. + sin(a * 9. + uTime * .3) * 4.); add = mix(uAccent, vec3(.3, 1., .7), .55) * exp(-at * at * 420.) * rays * (1. - smoothstep(-.3, .25, base)) * .9 * uReveal;
    }
    gl_FragColor = vec4((col * alpha + add) * uGain, alpha);
  }`;

// Camera-facing quad centred on the object. uSize is in world units (half width).
const BILL_VS = /* glsl */`
  uniform float uSize; varying vec2 vP; varying vec3 vC; varying float vFix;
  void main(){
    vP = position.xy * 2.;
    vec4 c = modelMatrix * vec4(0., 0., 0., 1.); vC = c.xyz;
    vec4 v = viewMatrix * c; float d = length(v.xyz), r = length(modelMatrix[0].xyz);
    vFix = 1. / sqrt(max(.05, 1. - min(.9, r * r / (d * d))));              // silhouette of a sphere up close
    v.xy += vP * uSize; gl_Position = projectionMatrix * v;
  }`;

const HALO_FS = /* glsl */`
  uniform float uSize, uRad, uReveal, uTime, uTarget, uPulse, uGain; uniform vec3 uLane, uSun, uStarCol;
  varying vec2 vP; varying vec3 vC; varying float vFix;
  void main(){
    float d = length(vP) * uSize / (uRad * vFix); vec2 dir = normalize(vP + 1e-5);
    vec3 s = mat3(viewMatrix) * normalize(uSun - vC);
    float lean = dot(dir, s.xy), side = .16 + .95 * smoothstep(-.55, .85, lean + s.z * .35), dusk = exp(-pow((lean + s.z * .35 + .1) * 2.6, 2.));
    float edge = smoothstep(1., .72, length(vP)), o = max(d - 1., 0.) * step(.9, d);
    vec3 air = mix(uLane * 1.1, uStarCol, dusk * .35);
    vec3 col = mix(vec3(.17, .17, .55) * .55, air, uReveal) * (exp(-o * 14.) * .62 + exp(-o * 3.2) * .12 * uReveal) * mix(.75, side, uReveal) * edge * smoothstep(.93, 1., d) * mix(1., uGain, uReveal);
    if (uTarget > .001) {                                                  // dashed ring round the next stage
      float r = 1.42 + .035 * sin(uTime * 2.2) + uPulse * .5, a = atan(vP.y, vP.x) + uTime * .16;
      float w = fwidth(d) * 1.2 + .006, ring = 1. - smoothstep(w, w * 1.9, abs(d - r));
      float dash = smoothstep(.0, .06, .34 - abs(fract(a * 24. / 6.2831853) - .5));
      float thin = (1. - smoothstep(w * .4, w, abs(d - r - .13))) * step(.5, fract(a * 4. / 6.2831853)) * .6;
      col += vec3(1., .62, .06) * (ring * dash + thin + exp(-abs(d - r) * 9.) * .12) * (1.05 + .45 * sin(uTime * 2.2) + uPulse * 2.5) * uTarget;
    }
    gl_FragColor = vec4(col, 1.);
  }`;

// Star layers. aData = size, phase, spike, tint.
const STARS_VS = /* glsl */`
  attribute vec4 aData; uniform float uTime, uPx, uTwinkle; uniform vec3 uTint; varying vec3 vCol; varying float vSpike;
  void main(){
    vec4 mv = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * mv;
    float tw = 1. - uTwinkle * (.5 + .5 * sin(uTime * (.6 + fract(aData.y * 7.) * 1.6) + aData.y * 40.));
    vCol = mix(mix(vec3(.80, .85, 1.), vec3(1., .78, .52), aData.w), uTint, .22) * tw; vSpike = aData.z;
    float s = aData.x * uPx * (1. + aData.z * 5.);
    vCol *= min(1., s) * smoothstep(.5, 3., -mv.z); gl_PointSize = max(1., s);
  }`;
const STARS_FS = /* glsl */`
  varying vec3 vCol; varying float vSpike;
  void main(){
    vec2 p = gl_PointCoord * 2. - 1.; float d = dot(p, p);
    float core = exp(-d * mix(3.2, 60., vSpike)), sp = exp(-abs(p.x) * 34.) * exp(-abs(p.y) * 4.5) + exp(-abs(p.y) * 34.) * exp(-abs(p.x) * 4.5);
    gl_FragColor = vec4(vCol * (core + vSpike * (sp * .55 + exp(-d * 9.) * .16)) * smoothstep(1., .6, d), 1.);
  }`;

// The road surface: dark deck, bright kerbs, running centre dashes; lit where already ridden.
const ROAD_VS = /* glsl */`
  attribute vec3 aAcross; attribute vec2 aAt; uniform float uW;
  varying float vX, vPos, vLen; varying vec3 vW;
  void main(){ vX = uv.x; vPos = aAt.x; vLen = aAt.y;
    vec4 w = modelMatrix * vec4(position + aAcross * vX * uW, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const ROAD_FS = /* glsl */`
  uniform vec3 uLegs[${MAXN}]; uniform float uPos, uTime, uN, uRoll, uGain; varying float vX, vPos, vLen; varying vec3 vW;
  void main(){
    float x = abs(vX), w = fwidth(vX) * .9 + .001; int leg = int(clamp(floor(vPos), 0., uN - 1.));
    vec3 lane = uLegs[0]; for (int i = 0; i < ${MAXN}; i++) if (i == leg) lane = uLegs[i];
    float ridden = smoothstep(uPos + .002, uPos - .012, vPos) * step(0., vPos);
    float kerb = smoothstep(.86 - w, .86 + w, x) * (1. - smoothstep(1. - w, 1., x));
    float blocks = step(.5, fract(vLen * .5));
    float cut = fwidth(vLen * .55), dash = smoothstep(.29 + cut, .29 - cut, abs(fract(vLen * .55 - uRoll * 6.) - .5)) * (1. - smoothstep(.09, .09 + w * 1.5, x));
    float run = pow(max(0., 1. - abs(fract(vLen * .035 - uTime * .11) - .5) * 9.), 2.);
    vec3 cold = vec3(.30, .28, .80), tint = mix(cold, lane, ridden);
    vec3 col = vec3(.010, .009, .034) + tint * mix(.03, .13, ridden) * (.4 + x * x);
    col += mix(tint, vec3(1.), .25) * kerb * mix(.42 + .22 * blocks, 1.25, ridden);
    col += mix(vec3(.75, .75, 1.), mix(lane, vec3(1.), .6), ridden) * dash * mix(.55, 1.3, ridden);
    col += tint * run * (.25 + ridden * .7);
    float ends = smoothstep(-.55, -.3, vPos) * (1. - smoothstep(uN + .985, uN + 1., vPos));
    gl_FragColor = vec4(col * mix(1., uGain, ridden), ends * mix(.82, .95, ridden));
  }`;

// Soft camera-facing ribbon used for the road's glow, the ship's trail and the go-live beam.
const RIBBON_VS = /* glsl */`
  attribute vec3 aTan; attribute vec2 aAt; uniform float uW, uMinPx, uH, uEndOn; varying float vX, vPos, vLen, vNear;
  void main(){
    vX = uv.x; vPos = aAt.x; vLen = aAt.y;
    vec4 v = modelViewMatrix * vec4(position, 1.); vec3 t = mat3(modelViewMatrix) * aTan;
    vec3 s = cross(t, v.xyz); float l = length(s), along = l / max(length(v.xyz), 1e-4); s = l > 1e-4 ? s / l : vec3(1., 0., 0.);
    float px = -v.z / (projectionMatrix[1][1] * uH * .5);
    v.xyz += s * uv.x * max(uW, uMinPx * px) * smoothstep(uEndOn * .3, uEndOn, along); vNear = smoothstep(.6, 3.5, -v.z);
    gl_Position = projectionMatrix * v;
  }`;
const GLOW_FS = /* glsl */`
  uniform vec3 uLegs[${MAXN}]; uniform float uPos, uN; varying float vX, vPos, vNear;
  void main(){
    int leg = int(clamp(floor(vPos), 0., uN - 1.)); vec3 lane = uLegs[0];
    for (int i = 0; i < ${MAXN}; i++) if (i == leg) lane = uLegs[i];
    float ridden = smoothstep(uPos + .002, uPos - .02, vPos) * step(0., vPos), g = pow(max(0., 1. - abs(vX)), 2.4);
    float ends = smoothstep(-.5, 0., vPos) * (1. - smoothstep(uN, uN + .1, vPos)), head = exp(-abs(vPos - uPos) * 35.) * ridden;
    gl_FragColor = vec4(mix(vec3(.10, .09, .34) * .55, lane * (.42 + head * .8), ridden) * g * ends * vNear, 1.);
  }`;
const TRAIL_FS = /* glsl */`
  uniform vec3 uCols[5]; uniform int uCount; uniform float uTime, uPower; varying float vX, vPos, vLen, vNear;
  void main(){
    float x = vX * .5 + .5, fade = pow(max(0., 1. - vPos), 1.5) * smoothstep(0., .10, vPos); vec3 col = uCols[0]; float soft = pow(max(0., 1. - abs(vX)), 1.3), core = 0.;
    if (uCount == 2) {                                                     // polka dots on the climber's trail
      vec2 c = vec2(vLen * 2.4 - uTime * 1.6, x * 3.); c.x += mod(floor(c.y), 2.) * .5;
      col = mix(uCols[0], uCols[1], smoothstep(.40, .28, length(fract(c) - .5)));
    } else if (uCount > 2) {
      float k = clamp(x * 5., 0., 4.999); int a = int(k);
      for (int i = 0; i < 5; i++) if (i == a) col = uCols[i];
      soft = (1. - smoothstep(.86, 1., abs(vX))) * .72;
    } else core = pow(max(0., 1. - abs(vX)), 9.);
    float sh = .82 + .18 * sin(vLen * 3.2 + uTime * 5.);
    gl_FragColor = vec4((col * soft + core * .7) * fade * sh * uPower * vNear, 1.);
  }`;
const BEAM_FS = /* glsl */`
  uniform vec3 uCol; uniform float uAge; varying float vX, vPos, vNear;
  void main(){
    float head = uAge * 2.4, on = smoothstep(head, head - .06, vPos), out1 = 1. - smoothstep(.75, 1.55, uAge);
    float g = pow(max(0., 1. - abs(vX)), 3.), core = pow(max(0., 1. - abs(vX)), 14.);
    float pulse = .6 + .7 * pow(.5 + .5 * sin(vPos * 26. - uAge * 22.), 3.);
    gl_FragColor = vec4((uCol * g * pulse + mix(uCol, vec3(1.), .7) * core * 1.6 + uCol * exp(-abs(vPos - head) * 18.) * g * 3.) * on * out1 * vNear, 1.);
  }`;

// Chequered bands (start arch, finish ring) and the banded ring of a won sprint.
const CHEQ_VS = /* glsl */`
  varying vec2 vP; varying vec3 vW, vC; void main(){ vP = position.xy; vC = modelMatrix[3].xyz;
  vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const CHEQ_FS = /* glsl */`
  uniform float uIn, uOut, uCells, uRows, uMode, uLit, uRad; uniform vec3 uCol, uSun; varying vec2 vP; varying vec3 vW, vC;
  void main(){
    float r = (length(vP) - uIn) / (uOut - uIn), a = atan(vP.y, vP.x) / 6.2831853, w = fwidth(r);
    vec3 L = normalize(uSun - vW), o = vC - vW; float along = dot(o, L), miss = length(o - L * along);
    float shade = along > 0. ? mix(1., .22, smoothstep(uRad, uRad * .9, miss) * step(.01, uRad)) : 1.;
    if (uMode > .5) {
      float b = .55 + .45 * sin(r * 34.) * sin(r * 13. + 1.), gap = smoothstep(.02, .05, abs(r - .62));
      gl_FragColor = vec4(mix(uCol, vec3(1.), .35) * b * shade * .85, (.30 + .5 * b) * gap * uLit * smoothstep(0., .06, r) * smoothstep(1., .94, r)); return;
    }
    vec2 c = vec2(a * uCells, clamp(r, .08, .92) * uRows), f = fwidth(c); f.x = min(f.x, .5);
    vec2 t = smoothstep(-f, f, abs(fract(c * .5) - .5) * 2. - .5);
    float q = t.x * (1. - t.y) + t.y * (1. - t.x), rim = smoothstep(.07 + w, .07, min(r, 1. - r));
    vec3 col = mix(vec3(.012, .011, .035), vec3(.90, .88, 1.) * mix(.38, .95, uLit), q) * shade;
    gl_FragColor = vec4(mix(col, uCol * mix(.5, 1.5, uLit), rim), 1.);
  }`;

// The rider: vertex colour, with aGlow saying how much each part shines by itself.
const RIDER_VS = /* glsl */`
  attribute float aGlow; varying vec3 vN, vW, vCol; varying float vGlow;
  void main(){ vCol = color; vGlow = aGlow; vN = normalize(mat3(modelMatrix) * normal);
    vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const RIDER_FS = /* glsl */`
  uniform vec3 uStarCol, uSun, uGlowCol; uniform float uGlow; varying vec3 vN, vW, vCol; varying float vGlow;
  void main(){
    vec3 n = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW), r = reflect(-V, n); if (dot(n, V) < 0.) n = -n;
    float key = max(dot(n, L), 0.), top = .5 + .5 * n.y, f = pow(1. - clamp(dot(n, V), 0., 1.), 3.);
    float wrap = clamp(dot(n, L) * .7 + .3, 0., 1.);
    vec3 col = vCol * (.16 + .20 * top + 1.25 * wrap * wrap * mix(vec3(1.), uStarCol, .30) + .24 * pow(max(dot(n, V), 0.), 2.));
    col += (pow(max(dot(r, L), 0.), 26.) * .28 + f * (.12 + .5 * smoothstep(-.4, .6, dot(n, L)))) * mix(vec3(1.), uStarCol, .5);
    gl_FragColor = vec4(mix(col, vCol * mix(vec3(1.), uGlowCol * 1.4, step(1.5, vGlow)) * uGlow, min(vGlow, 1.)), 1.);
  }`;
const GLINT_FS = /* glsl */`
  uniform vec3 uCol; uniform float uPower; varying vec2 vP;
  void main(){ float d = length(vP), e = smoothstep(1., .5, d);
    float s = exp(-abs(vP.y) * 40.) * exp(-abs(vP.x) * 3.5) * .35;
    gl_FragColor = vec4((uCol * (exp(-d * 5.5) * 1.1 + s) + vec3(1.) * exp(-d * 17.) * 1.3) * e * uPower, 1.); }`;
const EXHAUST_VS = /* glsl */`
  attribute vec4 aSeed; uniform float uTime, uPower, uPx; varying float vA; varying float vMix;
  void main(){
    float life = fract(aSeed.x + uTime * (.55 + aSeed.w * .7)); float reach = .8 + uPower * 1.5;
    vec3 p = vec3((aSeed.y - .5) * (.03 + life * .22), .10 + aSeed.z * (.05 + life * .30), -.62 - life * reach);
    vec4 v = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * v;
    float sc = length(modelMatrix[0].xyz);
    vA = (1. - life) * (1. - life) * min(1.3, .35 + uPower) * smoothstep(.4, 2., -v.z); vMix = life;
    gl_PointSize = clamp(uPx * sc * (.022 + .026 * aSeed.w) * (1. - life * .5) / -v.z, 1., 40.);
  }`;
const EXHAUST_FS = /* glsl */`
  uniform vec3 uCol; varying float vA, vMix;
  void main(){ vec2 p = gl_PointCoord * 2. - 1.; gl_FragColor = vec4(mix(vec3(1.), uCol, smoothstep(0., .35, vMix)) * exp(-dot(p, p) * 3.5) * vA, 1.); }`;

// The carrier. Plating, seams and lit windows are drawn from object space; aGlow > 0 shines, < 0 is plain.
const HULL_FS = /* glsl */`
  uniform vec3 uStarCol, uSun; uniform float uTime, uBay; varying vec3 vN, vW, vCol, vO, vNo; varying float vGlow;
  float hs(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main(){
    vec3 n = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW), an = abs(vNo); if (dot(n, V) < 0.) n = -n;
    vec2 q = an.x > max(an.y, an.z) ? vO.zy : an.y > an.z ? vO.zx : vO.xy; float w = fwidth(q.x) + fwidth(q.y), near = 1. - smoothstep(.04, .22, w);
    vec2 c = q * vec2(.26, .52); vec2 id = floor(c), f = abs(fract(c) - .5); float seam = max(smoothstep(.5 - w * .9 - .012, .5, f.x), smoothstep(.5 - w * 1.6 - .02, .5, f.y));
    float plate = hs(id), sub = hs(floor(q * vec2(2.6, 3.4)) + 9.); vec3 alb = vCol * (.90 + .12 * plate + .05 * sub * near) * (1. - .22 * seam * near);
    float within = step(abs(vO.x), 2.75) * step(-.38, vO.y) * step(vO.y, 4.4) * step(-11.6, vO.z) * step(vO.z, 1.2), key = max(dot(n, L), 0.) * (1. - .9 * within), top = .5 + .5 * n.y, f1 = pow(1. - clamp(dot(n, V), 0., 1.), 3.);
    vec3 col = alb * (vec3(.05, .055, .11) + .10 * top + .92 * key * mix(vec3(1.), uStarCol, .42)) + f1 * (.04 + .45 * smoothstep(-.3, .6, dot(n, L))) * uStarCol * .6;
    if (vGlow > -.5 && an.x > .35 && vO.z < -3.2 && vO.z > -21.) {                                              // two clean lines of windows
      float row = min(abs(vO.y - 3.15), abs(vO.y - 2.65)), gx = vO.z * 2.2 + step(2.9, vO.y) * .5, lit = step(.18, hs(vec2(floor(gx), step(2.9, vO.y))));
      col += vec3(1., .80, .50) * lit * smoothstep(.11 + w, .09, row) * mix(.45, smoothstep(.40, .34, abs(fract(gx) - .5)), near) * 1.15;
    }
    vec3 r3 = reflect(-V, n); col += (pow(max(dot(r3, L), 0.), 60.) * .45 + smoothstep(.2, .3, r3.y) * smoothstep(.75, .4, r3.y) * .10) * mix(vec3(1.), uStarCol, .4) * step(vGlow, .5);
    vec3 lamp = vec3(0., 3.4, -4.6) - vO; float inside = step(abs(vO.x), 2.75) * step(-.35, vO.y) * step(vO.y, 4.35) * step(-11.6, vO.z) * step(vO.z, 1.6);
    col += vCol * inside * vec3(1., .80, .52) * uBay * (.30 + 5. * max(dot(n, normalize(lamp)), 0.) / (3. + dot(lamp, lamp)));
    float spill = exp(-length(vO - vec3(0., 1.6, -.8)) * .55) * max(n.z, 0.); col += vCol * vec3(1., .8, .5) * spill * uBay * .5;
    gl_FragColor = vec4(mix(col, vCol * (vGlow > 1.5 ? .35 + 1.25 * pow(.5 + .5 * sin(uTime * 1.1 + vO.z * .55), 3.) : 1.3), clamp(vGlow, 0., 1.)), 1.);
  }`;
const HULL_VS = /* glsl */`
  attribute float aGlow; varying vec3 vN, vW, vCol, vO, vNo; varying float vGlow;
  void main(){ vCol = color; vGlow = aGlow; vO = position; vNo = normal; vN = normalize(mat3(modelMatrix) * normal);
    vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// The horizon ship: heat-scored armour. aGlow: -1 plain, 0 plated, up to 1 a steady light, 2 a seam and 3 the
// field ring (both live only while charged), 4 an engine face.
const ARMOUR_FS = /* glsl */`
  uniform vec3 uStarCol, uSun; uniform float uTime, uBay, uCharge, uSoot, uHeat, uJets; varying vec3 vN, vW, vCol, vO, vNo; varying float vGlow;
  ${NOISE}
  float hs(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main(){
    vec3 n = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW), an = abs(vNo); if (dot(n, V) < 0.) n = -n;
    vec2 q = an.x > max(an.y, an.z) ? vO.zy : an.y > an.z ? vO.zx : vO.xy; float w = fwidth(q.x) + fwidth(q.y), near = 1. - smoothstep(.05, .30, w), plated = step(-.5, vGlow) * step(vGlow, .5);
    vec2 c = q * vec2(.30, .46); c += vec2(.5, .22); vec2 id = floor(c), f = abs(fract(c) - .5);
    float seam = max(smoothstep(.5 - w * .7 - .025, .5, f.x), smoothstep(.5 - w - .035, .5, f.y)) * plated, plate = hs(id), bolt = smoothstep(.10, .07, length(vec2(f.x - .38, f.y - .36))) * plated * near;
    float burn = vn(vec3(vO.xy * .55, vO.z * .16) + 4.), streak = vn(vec3(vO.xy * 2.6, vO.z * .22));                 // scoring runs back from the prow
    float prow = exp(min(vO.z + 1., 0.) * .16), scored = smoothstep(.30, .75, burn * .6 + streak * .4) * (.35 + .65 * prow);
    vec3 alb = vCol * mix(1., .80 + .40 * plate, plated) * (1. - .45 * seam * near + .25 * bolt);
    alb = mix(alb, alb * vec3(1.30, .72, .46), scored * .55 * plated);
    alb = mix(alb, vec3(.018, .016, .018), uSoot * plated * smoothstep(.12, .70, burn * .75 + streak * .25) * (.60 + .36 * prow));
    alb = mix(alb, vec3(.30, .28, .27), uSoot * plated * smoothstep(.52, .95, burn) * smoothstep(.35, .8, streak) * .30);                         // ash where the armour has gone
    float within = step(abs(vO.x), 2.80) * step(-.38, vO.y) * step(vO.y, 4.45) * step(-11.6, vO.z) * step(vO.z, -.9), key = max(dot(n, L), 0.) * (1. - .9 * within), top = .5 + .5 * n.y, f1 = pow(1. - clamp(dot(n, V), 0., 1.), 3.);
    vec3 col = alb * (vec3(.07, .07, .12) + .13 * top + 1.15 * key * mix(vec3(1.), uStarCol, .42)) + f1 * (.05 + .50 * smoothstep(-.4, .6, dot(n, L))) * uStarCol * mix(.7, .3, uSoot);
    col += pow(max(dot(reflect(-V, n), L), 0.), 24.) * .22 * (1. - uSoot * .8) * mix(vec3(1.), uStarCol, .4) * step(vGlow, .5);
    col += vec3(1., .26, .05) * uHeat * plated * prow * (prow * prow * (.10 + 1.15 * smoothstep(.25, .85, burn * .5 + streak * .5)) + seam * .9);
    vec3 lamp = vec3(0., 3.4, -4.6) - vO; col += vCol * within * vec3(1., .74, .44) * uBay * (.34 + 5. * max(dot(n, normalize(lamp)), 0.) / (3. + dot(lamp, lamp)));
    float live = uCharge * (.80 + .20 * sin(uTime * .9 + vO.z * .5)); vec3 lit = vCol * 1.3;
    if (vGlow > 3.5) lit = mix(vec3(.012), vCol * (.55 + 1.1 * uJets), uCharge);
    else if (vGlow > 2.5) lit = mix(vec3(.020, .018, .030), vCol * (1.05 + .55 * sin(atan(vO.y, vO.x) * 3. + uTime * 1.3) * .5 + .3), uCharge);
    else if (vGlow > 1.5) lit = mix(vCol * vec3(.060, .030, .022), vCol * 1.35, live);
    gl_FragColor = vec4(mix(col, lit, clamp(vGlow, 0., 1.)), 1.);
  }`;
// Its field: a band of light at the ring while it waits, spreading over the whole ship before a dive.
const FIELD_VS = /* glsl */`
  varying vec3 vN, vW, vO; void main(){ vO = position; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FIELD_FS = /* glsl */`
  uniform float uTime, uField, uSpread; varying vec3 vN, vW, vO;
  void main(){
    vec3 V = normalize(cameraPosition - vW); float f = pow(1. - clamp(abs(dot(normalize(vN), V)), 0., 1.), 2.4), z = vO.z + 5.5, a = atan(vO.y - 2.05, vO.x), reach = 1.5 + uSpread * 21.;
    float cover = smoothstep(reach, reach - 1.4 - uSpread * 2., abs(z)), front = exp(-pow((abs(z) - reach + .8) / .55, 2.)) * smoothstep(0., .1, uSpread) * smoothstep(1., .8, uSpread);
    float u = a * 7.639, v = z * 1.15, wx = max(fwidth(u), fwidth(v)); vec2 h = abs(fract(vec2(u + v * .5, v)) - .5); float cell = smoothstep(.44 - wx, .5, max(h.x, h.y)) * (1. - smoothstep(.15, .5, wx));
    float wave = .5 + .5 * sin(z * 1.3 - uTime * 1.6 + sin(a * 3. + uTime * .5) * 1.4);
    vec3 col = mix(vec3(.42, .30, 1.), vec3(.30, .85, 1.), wave) * (f * (.55 + .55 * wave) + cell * (.05 + .16 * wave) + .012) * cover + vec3(.70, .80, 1.) * front * .45;
    gl_FragColor = vec4(col * uField, 1.);
  }`;

// Modelled assets. Colour, relief and surface (r = occlusion, g = roughness, b = metal, or for the rider how much
// of the trail's colour a spot takes) come from their textures; light comes from the sun and from the sky itself.
const MODEL_VS = /* glsl */`
  varying vec3 vN, vW, vO; varying vec2 vUv; varying float vJersey, vShine;
  #ifdef RIGGED
  attribute vec4 _rig; uniform mat4 uBones[8];
  #else
  uniform vec3 uShift;                                         // from the part's own centre to the ship's
  #endif
  void main(){
    vec4 p = vec4(position, 1.); vec3 n = normal; vJersey = vShine = 0.; vO = position; vUv = uv;
    #ifdef RIGGED
    mat4 a = uBones[int(_rig.x + .5)], b = uBones[int(_rig.y + .5)]; float w = _rig.z / 255.;
    p = mix(a * p, b * p, w); n = mix(mat3(a) * n, mat3(b) * n, w); vJersey = step(.5, _rig.x) * step(_rig.x, 1.5); vShine = _rig.w;
    #else
    vO += uShift;
    #endif
    vN = normalize(mat3(modelMatrix) * n); vec4 q = modelMatrix * p; vW = q.xyz; gl_Position = projectionMatrix * viewMatrix * q;
  }`;
const MODEL_FS = /* glsl */`
  uniform mat4 modelMatrix; uniform sampler2D tColour, tRelief, tSurface, uSky; uniform vec3 uStarCol, uSun; uniform float uTime, uSkyOn; varying vec3 vN, vW, vO; varying vec2 vUv; varying float vJersey, vShine;
  #ifdef RIGGED
  uniform vec3 uTrail[5], uGlowCol; uniform int uJersey;
  #else
  uniform float uBay, uSoot, uHeat; ${NOISE}
  #endif
  vec3 heaven(vec3 d, float blur){
    vec3 plain = mix(vec3(.010, .010, .022), vec3(.045, .045, .085), smoothstep(-.4, .9, d.y));
    vec3 seen = textureLod(uSky, vec2(fract(atan(d.z, -d.x) / 6.2831853), 1. - acos(clamp(d.y, -1., 1.)) / 3.14159265), blur * 7.5).rgb;
    return mix(plain, seen * 1.6 + plain * .5, uSkyOn);
  }
  void main(){
    vec4 base = texture2D(tColour, vUv); vec3 s = texture2D(tSurface, vUv).rgb, bump = texture2D(tRelief, vUv).xyz * 2. - 1.;
    vec3 g = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW); float flip = gl_FrontFacing ? 1. : -1.; g *= flip;
    vec3 px = dFdx(vW), py = dFdy(vW); vec2 tx = dFdx(vUv), ty = dFdy(vUv); vec3 a = cross(py, g), b = cross(g, px), T = a * tx.x + b * ty.x, B = a * tx.y + b * ty.y;
    float size = max(dot(T, T), dot(B, B)); size = size > 0. ? inversesqrt(size) : 0.; vec3 n = normalize(T * bump.x * size - B * bump.y * size + g * bump.z);
    vec3 alb = base.rgb; float ao = s.r, rough = clamp(s.g, .05, 1.), metal = s.b;
    #ifdef RIGGED
    metal = 0.; vec3 dye = uTrail[0];
    if (vJersey > .5 && uJersey > 0) {                                     // the climber's spots, or a champion's bands
      vec2 q = vec2(vO.x, vO.y * .57 + vO.z * .82);
      if (uJersey == 1) { vec2 c = q / vec2(.058, .050); c.x += mod(floor(c.y), 2.) * .5; dye = mix(vec3(.60), uTrail[0], smoothstep(.36, .32, length(fract(c) - .5))); }
      else { float k = (q.y - .775) / .017; dye = k > 0. && k < 5. ? uTrail[int(k)] : vec3(.60); }
    }
    alb *= mix(vec3(1.), dye, s.b);
    #else
    float burn = vn(vec3(vO.xy * .55, vO.z * .16) + 4.), streak = vn(vec3(vO.xy * 2.6, vO.z * .22)), prow = exp(min(vO.z + 1., 0.) * .16), dirt = uSoot * smoothstep(.10, .70, burn * .65 + streak * .35) * (.62 + .34 * prow);
    alb = mix(alb, vec3(.020, .017, .018) + alb * .10, dirt); alb = mix(alb, vec3(.26, .24, .23) * (.6 + alb), uSoot * smoothstep(.52, .95, burn) * smoothstep(.35, .8, streak) * .30);
    rough = mix(rough, .92, dirt); metal *= 1. - dirt * .85;
    float within = step(abs(vO.x), 2.80) * step(-.40, vO.y) * step(vO.y, 4.45) * step(-11.7, vO.z) * step(vO.z, .3 + vO.y * .25);
    #endif
    float key = max(dot(n, L), 0.) * smoothstep(-.12, .10, dot(g, L)), ndv = clamp(dot(n, V), .001, 1.), top = .5 + .5 * n.y; vec3 H = normalize(L + V), sun = mix(vec3(1.), uStarCol, .40);
    #ifndef RIGGED
    key *= 1. - .92 * within;
    #else
    key = mix(key, max(dot(n, L) * .75 + .25, 0.) * smoothstep(-.35, .15, dot(g, L)), .55);                // cloth and skin let light round the edge
    #endif
    float a2 = rough * rough; a2 *= a2; float ndh = max(dot(n, H), 0.), k = ndh * ndh * (a2 - 1.) + 1., shine = min(a2 / (3.1416 * k * k), 24.) * .25 / max(mix(ndv * max(dot(n, L), .0) * 4., 1., .5), .1);
    vec3 f0 = mix(vec3(.04), alb, metal), fres = f0 + (max(vec3(1. - rough), f0) - f0) * pow(1. - ndv, 5.), body = alb * (1. - metal * .85), R = reflect(-V, n);
    float open = clamp(pow(ndv + ao, exp2(-12. * rough - 1.)) - 1. + ao, 0., 1.);
    vec3 col = body * (vec3(.060, .062, .105) + .125 * top + heaven(n, 1.) * 1.2) * ao * AMBIENT;
    col += body * key * 1.22 * sun * mix(1., ao, .35) + sun * min(shine, 6.) * fres * key * 1.5;
    col += heaven(R, rough) * fres * open * 3.4 + fres * open * smoothstep(.18, .34, R.y) * smoothstep(.78, .44, R.y) * (1. - rough) * vec3(.30, .32, .48);      // sky, and one soft lamp overhead
    float rim = pow(1. - clamp(dot(g, V), 0., 1.), 3.); col += rim * ao * (.04 + .42 * smoothstep(-.4, .6, dot(g, L))) * uStarCol * RIM;
    #ifdef RIGGED
    if (vShine > 1.5) col = base.rgb * 1.5; else if (vShine > .5) col = mix(vec3(1.), uGlowCol * 1.4, .92) * 1.25;
    #else
    vec3 lamp = vec3(0., 3.4, -4.6) - vO; col += alb * within * ao * vec3(1., .78, .50) * uBay * (.40 + 5.5 * max(dot(n, normalize(mat3(modelMatrix) * lamp)), 0.) / (3. + dot(lamp, lamp)));
    float spill = exp(-length(vO - vec3(0., 1.6, -.8)) * .55) * (1. - within); col += alb * vec3(1., .8, .5) * spill * uBay * .45;
    col += vec3(1., .26, .05) * uHeat * (1. - within) * prow * (prow * prow * (.10 + 1.15 * smoothstep(.25, .85, burn * .5 + streak * .5)) + (1. - ao) * 1.2);
    #endif
    gl_FragColor = vec4(col, 1.);
  }`;

// The far sky: the painted nebula of the system, fading over to its panorama once that has arrived.
const SKY_FS = /* glsl */`
  uniform sampler2D uNebula, uPanorama; uniform float uMix, uLight; varying vec2 vUv;
  void main(){ vec3 c = uMix < 1. ? texture2D(uNebula, vUv).rgb : vec3(0.); if (uMix > 0.) c = mix(c, texture2D(uPanorama, vUv).rgb * 1.15, uMix); gl_FragColor = vec4(c * uLight, 1.); }`;
const SKY_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;

// Race furniture. aGlow parts wait in dim violet and take the leg's colour once the rider has passed.
const POST_VS = /* glsl */`
  attribute float aGlow, aAt; attribute vec2 aPips; varying vec3 vN, vW, vCol; varying float vGlow, vAt;
  void main(){ vCol = color; vGlow = aGlow; vAt = aAt; vec3 p = position; if (aGlow > 1.5 && aGlow - 1. > aPips.x + .5) p *= 0.;
    vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.); vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const POST_FS = /* glsl */`
  uniform vec3 uLegs[${MAXN}], uStarCol, uSun; uniform float uPos, uN, uRoll, uChase; varying vec3 vN, vW, vCol; varying float vGlow, vAt;
  void main(){
    vec3 n = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW); int leg = int(clamp(floor(vAt), 0., uN - 1.));
    vec3 lane = uLegs[0]; for (int i = 0; i < ${MAXN}; i++) if (i == leg) lane = uLegs[i];
    float on = smoothstep(uPos + .005, uPos - .002, vAt), wave = pow(.5 + .5 * sin((vAt * 22. + uRoll) * 6.2831853), 6.) * uChase;
    vec3 col = vCol * (.10 + .9 * max(dot(n, L), 0.) + .15 * max(dot(n, V), 0.));
    vec3 glow = mix(vec3(.20, .20, .62) * (.8 + wave * 1.2), mix(lane, vec3(1.), .18) * (1.35 + wave * .7), on);
    gl_FragColor = vec4(mix(col, glow, step(.5, vGlow)), 1.);
  }`;
// Finish arches: same idea, one per planet, lit by the win.
const ARCH_FS = /* glsl */`
  uniform vec3 uLane, uStarCol, uSun; uniform float uLit, uTime, uLive; varying vec3 vN, vW, vCol; varying float vGlow;
  void main(){
    vec3 n = normalize(vN), V = normalize(cameraPosition - vW), L = normalize(uSun - vW);
    vec3 col = vCol * (.10 + 1. * max(dot(n, L), 0.) * mix(vec3(1.), uStarCol, .4) + .20 * max(dot(n, V), 0.)) + uLane * uLit * .06;
    vec3 cold = vec3(.24, .24, .74) * (.55 + .35 * uLive * (.5 + .5 * sin(uTime * 1.6)));
    vec3 glow = vGlow > 1.5 ? mix(vec3(.10, .10, .22), vCol * 1.15, .25 + .75 * uLit) : mix(cold, mix(uLane, vec3(1.), .22) * 1.55, uLit);
    gl_FragColor = vec4(mix(col, glow, step(.5, vGlow)), 1.);
  }`;
const RAIL_FS = /* glsl */`
  uniform vec3 uLegs[${MAXN}]; uniform float uPos, uN; varying float vX, vPos, vLen; varying vec3 vW;
  void main(){
    int leg = int(clamp(floor(vPos), 0., uN - 1.)); vec3 lane = uLegs[0]; for (int i = 0; i < ${MAXN}; i++) if (i == leg) lane = uLegs[i];
    float ridden = smoothstep(uPos + .002, uPos - .012, vPos) * step(0., vPos), ends = smoothstep(.01, .04, vPos) * (1. - smoothstep(uN - .04, uN - .01, vPos));
    gl_FragColor = vec4(mix(vec3(.13, .13, .36), mix(lane, vec3(1.), .1) * .85, ridden), ends * .9);
  }`;
// Camera flashes from the crowd along the last stretch of a stage.
const CROWD_VS = /* glsl */`
  attribute vec4 aSeed; uniform float uTime, uPower, uPx; varying vec3 vCol;
  void main(){ vec4 v = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * v;
    float k = fract(aSeed.x + uTime * (.5 + aSeed.y)), f = exp(-k * 14.) * step(aSeed.z, uPower) + .10 * uPower;
    vCol = mix(vec3(1.), aSeed.w < .5 ? vec3(1., .8, .4) : vec3(.6, .85, 1.), .45) * f * 1.6; gl_PointSize = clamp(uPx * (.05 + .10 * f) / -v.z, 1., 18.); }`;

// Fireworks. Every spark is drawn several times at slightly earlier ages, which makes its tail.
const BURST_VS = /* glsl */`
  attribute vec4 aSeed; attribute float aLag; uniform float uAge, uScale, uPx; uniform vec3 uCols[5]; varying vec3 vCol;
  void main(){
    float shell = floor(aSeed.w * 4.999), wait = shell * .30, age = max(0., uAge - wait - aLag * .055);
    float life = 1.3 + fract(aSeed.w * 31.) * 1.5, k = age / life, go = (1. - exp(-2.1 * age)) / 2.1;
    vec3 off = shell < .5 ? vec3(0.) : vec3(cos(shell * 2.4 + .6), .55 + .18 * shell, sin(shell * 2.4 + .6)) * .42;
    vec3 p = (off + position * ((shell < .5 ? .16 : .01) + (.35 + aSeed.x) * go * (shell < .5 ? 1. : .55))) * uScale; p.y -= .10 * age * age * uScale;
    vec4 v = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * v;
    int c = int(aSeed.y * 4.999); vec3 col = uCols[0]; for (int i = 0; i < 5; i++) if (i == c) col = uCols[i];
    if (shell > .5) col = mix(uCols[0], col, .55); float on = step(.001, age) * step(k, 1.), fade = pow(max(0., 1. - k), 1.4) * (1. - aLag * .15);
    float tw = .7 + .3 * sin(uAge * 30. * aSeed.z + aSeed.x * 50.);
    vCol = (shell > .5 ? smoothstep(0., .25, age) * .8 : 1.) * mix(col, vec3(1.), .35 * exp(-age * 3.)) * on * fade * mix(1., tw, smoothstep(.5, .9, k)) * 1.5;
    gl_PointSize = on * clamp(uPx * uScale * (.012 + .012 * aSeed.z) * (1. - aLag * .14) / -v.z, 1.5, 26.);
  }`;
const BURST_FS = /* glsl */`varying vec3 vCol; void main(){ vec2 p = gl_PointCoord * 2. - 1.; gl_FragColor = vec4(vCol * exp(-dot(p, p) * 3.), 1.); }`;

const SHOCK_VS = /* glsl */`
  uniform float uSize, uFlat; varying vec2 vP;
  void main(){ vP = position.xy * 2.; vec4 v = viewMatrix * modelMatrix * vec4(0., 0., 0., 1.);
    if (uFlat > .5) v = viewMatrix * modelMatrix * vec4(vP * uSize, 0., 1.); else v.xy += vP * uSize;
    gl_Position = projectionMatrix * v; }`;
const SHOCK_FS = /* glsl */`
  uniform float uProg, uFlat; uniform vec3 uColA, uColB; varying vec2 vP;
  float band(float d, float r, float w){ float x = (d - r) / w; return x > 0. ? exp(-x * x * 6.) : exp(-x * x * .5); }
  void main(){
    float d = length(vP), k = 1. - pow(1. - uProg, 2.6), f = pow(1. - uProg, 1.6);
    vec3 col = mix(uColA, vec3(1.), .25) * band(d, k * .93, .028 * (1.3 - uProg)) * .75 + uColB * band(d, k * .70, .022) * .22;
    gl_FragColor = vec4(col * (1. - uFlat * .55) * f * smoothstep(1., .93, d), 1.);
  }`;

const STREAK_VS = /* glsl */`
  attribute vec4 aSeed; attribute vec2 aCorner; uniform float uTravel, uStretch; varying float vA, vT; varying vec3 vTint;
  void main(){
    float a = aSeed.x * 6.2831853, r = 2.2 + pow(aSeed.y, .7) * 26.; vec2 dir = vec2(cos(a), sin(a));
    float z = -130. + mod(aSeed.z * 130. + uTravel * (.75 + .5 * aSeed.w), 130.), len = .05 + uStretch * (5. + 16. * aSeed.w);
    z -= aCorner.x * len; vec2 p = dir * r + vec2(-dir.y, dir.x) * aCorner.y * (.018 + .03 * aSeed.w);
    vA = smoothstep(-130., -85., z) * smoothstep(-1., -7., z); vT = aCorner.x; vTint = vec3(aSeed.w, aSeed.y, 0.);
    gl_Position = projectionMatrix * vec4(p, min(z, -.4), 1.);
  }`;
const STREAK_FS = /* glsl */`
  uniform float uPower; uniform vec3 uCol; varying float vA, vT; varying vec3 vTint;
  void main(){ gl_FragColor = vec4(mix(vec3(.75, .85, 1.), uCol, vTint.x * .8) * vA * (1. - vT * .85) * uPower, 1.); }`;
const TUNNEL_VS = /* glsl */`varying vec3 vO; void main(){ vO = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
const TUNNEL_FS = /* glsl */`
  uniform float uTravel, uPower, uTime; uniform vec3 uA, uB; varying vec3 vO;
  ${NOISE}
  void main(){
    vec2 d = normalize(vO.xy); float z = -vO.z, tw = z * .012 + uTime * .3; d = mat2(cos(tw), -sin(tw), sin(tw), cos(tw)) * d;
    float s1 = vn(vec3(d * 16., z * .035 + uTravel * .035)), s2 = vn(vec3(d * 38., z * .05 + uTravel * .06)), m = vn(vec3(d * 2.2, z * .02 + uTravel * .018));
    float line = pow(s1, 5.) * 2.4 + pow(s2, 7.) * 3.2;
    vec3 col = mix(uA, uB, smoothstep(.3, .7, m)); float far = exp(-max(0., 190. - z) * .022);
    float hoop = pow(.5 + .5 * sin(z * .11 + uTravel * .11 + vn(vec3(d * 3., uTime)) * 1.6), 22.), braid = pow(.5 + .5 * sin(atan(d.y, d.x) * 3. + z * .05 + uTravel * .02), 9.) * vn(vec3(d * 9., z * .06 + uTravel * .05));
    col += mix(uB, uA, m) * hoop * .55; line += braid * 1.3;
    gl_FragColor = vec4((col * (line * 1.5 + m * m * .5) + mix(col, vec3(1.), .55) * line * line * .20 + mix(col, vec3(1.), .5) * far * .9) * uPower * smoothstep(2., 26., z), 1.);
  }`;

const GRADE = {
  uniforms: {
    tDiffuse: { value: null }, uTime: { value: 0 }, uBright: { value: 1 }, uFade: { value: 1 }, uFlash: { value: 0 },
    uFlashCol: { value: new THREE.Color(1, 1, 1) }, uBlur: { value: 0 }, uCentre: { value: new THREE.Vector2(0.5, 0.5) },
    uGrain: { value: 0.05 }, uCA: { value: 1 }, tGlow: { value: null }, uSunAt: { value: new THREE.Vector2(0.5, 0.5) }, uRays: { value: 0 }, uRed: { value: 0 },
    uSunCol: { value: new THREE.Color(1, 1, 1) }, uAspect: { value: 1 }, uSoft: { value: 0 }, uSharp: { value: new THREE.Vector3(0.5, 0.5, 0.3) },
  },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse, tGlow; uniform float uRed, uRays, uAspect, uSoft; uniform vec3 uSunCol, uSharp; uniform vec2 uSunAt; uniform float uTime, uBright, uFade, uFlash, uBlur, uGrain, uCA; uniform vec3 uFlashCol; uniform vec2 uCentre; varying vec2 vUv;
    float h(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    void main(){
      vec2 c = vUv - .5; float d2 = dot(c, c); vec2 off = c * d2 * .011 * uCA; vec3 col;
      if (uBlur > .002) {                                                  // zoom blur, only while a shot asks for it
        vec2 v = (vUv - uCentre) * uBlur; float j = h(gl_FragCoord.xy); col = vec3(0.);
        for (int i = 0; i < 9; i++) col += texture2D(tDiffuse, vUv - v * (float(i) + j) / 9.).rgb;
        col /= 9.;
      } else if (uSoft > .01) {                                            // a long lens: only the subject is sharp
        float s = smoothstep(uSharp.z, uSharp.z * 2.6, length((vUv - uSharp.xy) * vec2(uAspect, 1.))) * uSoft; col = texture2D(tDiffuse, vUv).rgb; float w = 1., j = h(gl_FragCoord.xy) * 6.28;
        if (s > .02) for (int i = 0; i < 12; i++) { float a = j + float(i) * 2.39996, q = sqrt((float(i) + .5) / 12.); vec3 x = min(texture2D(tDiffuse, vUv + vec2(cos(a) / uAspect, sin(a)) * q * s * .009).rgb, vec3(4.)); float k = 1. + dot(x, vec3(.5)); col += x * k; w += k; }
        col /= w;
      } else col = vec3(texture2D(tDiffuse, vUv).r, texture2D(tDiffuse, vUv - off).g, texture2D(tDiffuse, vUv - off * 2.).b);
      col = min(max(col, 0.), 60.);
      if (uRays > .004) {                                                  // shafts from the body behind, broken by whatever crosses it
        vec2 to = uSunAt - vUv, st = to * .055; float reach = exp(-length(to * vec2(uAspect, 1.)) * 1.5), j = h(gl_FragCoord.xy + 7.); vec3 ray = vec3(0.);
        for (int i = 0; i < 14; i++) { vec2 q = vUv + st * (float(i) + j); float near = exp(-length((q - uSunAt) * vec2(uAspect, 1.)) * 3.2); ray += min(texture2D(tGlow, clamp(q, 0., 1.)).rgb, vec3(2.)) * near; }
        col += ray / 14. * reach * uRays * .9;
        float seen = dot(texture2D(tGlow, clamp(uSunAt, 0., 1.)).rgb, vec3(.4)), dy = abs(vUv.y - uSunAt.y), dx = (vUv.x - uSunAt.x) * uAspect;
        col += mix(uSunCol, vec3(.45, .65, 1.), .45) * (exp(-dy * 150.) * .14 + exp(-dy * 34.) * .022) * exp(-dx * dx * 1.1) * min(seen, 1.) * uRays;
      }
      vec2 a = c * vec2(1., .9); col *= mix(1., smoothstep(.82, .22, length(a)), .62);
      float l = dot(col, vec3(.3, .6, .1)), n = h(floor(gl_FragCoord.xy) + fract(uTime * 7.13) * 611.) - .5;
      col += n * uGrain * (sqrt(max(l, 0.)) * .35 + .008);
      if (uRed > .003) { float lum = dot(col, vec3(.35, .5, .15)); col = mix(col, vec3(1.5, .34, .10) * lum, uRed); }   // light climbing out of the gateway
      col = (col * uBright + uFlashCol * uFlash * uFlash * uFlash * 7.) * uFade;
      gl_FragColor = vec4(max(col, 0.), 1.);
    }`,
};

// ---------- geometry builders ----------

// Give a geometry vertex colours and a glow amount, ready for merging. `hex` may be a function of x, y, z.
function paint(geometry, hex, glow = 0) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry, n = g.attributes.position.count, at = g.attributes.position, c = new THREE.Color();
  if (g !== geometry) geometry.dispose();
  const colour = new Float32Array(n * 3);
  if (typeof hex === 'string') c.set(hex);
  for (let i = 0; i < n; i++) {
    if (typeof hex === 'function') { const k = i - (i % 6), mid = (get) => (get(k) + get(k + 1) + get(k + 2) + get(k + 3) + get(k + 4) + get(k + 5)) / 6; c.set(hex(mid((j) => at.getX(j)), mid((j) => at.getY(j)), mid((j) => at.getZ(j)))); }
    c.toArray(colour, i * 3);
  }
  g.deleteAttribute('uv');
  g.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  g.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  return g;
}

function merged(parts) {
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

function strut(a, b, r, r2 = r, sides = 8) {
  const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b), g = new THREE.CylinderGeometry(r2, r, from.distanceTo(to), sides);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()));
  return g.translate(...from.add(to).multiplyScalar(0.5).toArray());
}

const box = (w, h, d, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const blob = (r, x, y, z, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 18, 14).scale(sx, sy, sz).translate(x, y, z);
const facets = (g) => { const flat = g.index ? g.toNonIndexed() : g; flat.computeVertexNormals(); return flat; };

// A smooth body part: ellipses [y, z, half-width, half-depth] strung along a path in the y-z plane.
function loft(rows, sides = 18) {
  const at = [], index = [], n = rows.length;
  rows.forEach(([y, z, rx, rt], i) => {
    const p = rows[Math.max(0, i - 1)], q = rows[Math.min(n - 1, i + 1)], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, ty = (q[0] - p[0]) / l, tz = (q[1] - p[1]) / l;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * TAU;
      at.push(Math.cos(a) * rx, y - tz * Math.sin(a) * rt, z + ty * Math.sin(a) * rt);
      if (i < n - 1) { const u = i * sides + k, v = i * sides + ((k + 1) % sides); index.push(u, v, u + sides, v, v + sides, u + sides); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((at.length / 3) * 2), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// ---------- the rider, in metres, facing +z, wheels on y = 0 ----------

const SKIN = '#b9805a', NAVY = '#1b1f4a', FRAME = '#e9e6ff', CARBON = '#17163a';
const RIG = { hipY: 1.0, hipZ: -0.215, hipX: 0.095, bbY: 0.285, bbZ: -0.05, crank: 0.172, foot: 0.115, thigh: 0.455, shin: 0.445, rear: -0.49, front: 0.53 };

function bikeFrame() {
  const { bbY, bbZ, rear, front } = RIG, bb = [0, bbY, bbZ], seat = [0, 0.79, -0.2], head = [0, 0.80, 0.335], neck = [0, 0.67, 0.375];
  const parts = [
    paint(strut(bb, neck, 0.034, 0.028, 12), FRAME), paint(strut(bb, seat, 0.021, 0.019, 10), FRAME), paint(strut([0, 0.765, -0.195], head, 0.019, 0.021, 10), FRAME),
    paint(strut(neck, [0, 0.87, 0.318], 0.024, 0.021, 10), RED), paint(strut(seat, [0, 0.925, -0.235], 0.014, 0.014, 8), CARBON),
    paint(loft([[0.935, -0.375, 0.004, 0.01], [0.945, -0.36, 0.066, 0.018], [0.95, -0.29, 0.062, 0.02], [0.95, -0.2, 0.028, 0.018], [0.945, -0.1, 0.014, 0.012], [0.944, -0.09, 0.002, 0.004]], 14), CARBON),
    paint(strut([0, 0.875, 0.317], [0, 0.915, 0.405], 0.015, 0.015, 8), CARBON), paint(strut([-0.205, 0.918, 0.408], [0.205, 0.918, 0.408], 0.0135, 0.0135, 10), CARBON),
    paint(blob(0.05, 0, bbY, bbZ, 0.7, 1, 1), FRAME),
    paint(box(0.018, 0.05, 0.012, 0, 0.86, -0.255), '#ff2f4f', 1),             // tail lamp
  ];
  for (const s of [-1, 1]) {
    parts.push(
      paint(strut([s * 0.03, bbY, bbZ - 0.02], [s * 0.05, WHEEL_R, rear], 0.013, 0.009), FRAME), paint(strut([s * 0.02, 0.74, -0.19], [s * 0.05, WHEEL_R, rear], 0.010, 0.008), FRAME),
      paint(strut([s * 0.03, 0.685, 0.372], [s * 0.048, WHEEL_R, front], 0.016, 0.010), CARBON),
      paint(new THREE.TorusGeometry(0.062, 0.0125, 8, 18, Math.PI * 1.05).rotateZ(-Math.PI / 2).rotateY(-Math.PI / 2).translate(s * 0.205, 0.857, 0.445), CARBON),
      paint(strut([s * 0.205, 0.918, 0.405], [s * 0.205, 0.935, 0.50], 0.014, 0.018, 8), CARBON), paint(blob(0.02, s * 0.205, 0.955, 0.505, 0.8, 1.5, 0.9), CARBON),
    );
  }
  return merged(parts);
}

function crankSet() {
  const { crank } = RIG, teeth = [], ring = new THREE.Shape();
  for (let i = 0; i < 80; i++) { const a = (i / 80) * TAU, r = 0.098 + (i % 4 < 2 ? 0.006 : 0); teeth.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r)); }
  ring.setFromPoints(teeth);
  ring.holes.push(new THREE.Path().absarc(0, 0, 0.078, 0, TAU, true));
  const parts = [
    paint(new THREE.ExtrudeGeometry(ring, { depth: 0.006, bevelEnabled: false }).rotateY(Math.PI / 2).translate(0.055, 0, 0), YELLOW, 0.55),
    paint(strut([-0.075, 0, 0], [0.075, 0, 0], 0.016), CARBON),
  ];
  for (let i = 0; i < 5; i++) { const a = (i / 5) * TAU; parts.push(paint(strut([0.058, 0, 0], [0.058, Math.cos(a) * 0.085, Math.sin(a) * 0.085], 0.009, 0.007, 6), CARBON)); }
  for (const s of [1, -1]) parts.push(paint(strut([s * 0.075, 0, 0], [s * 0.082, s * crank, 0], 0.015, 0.011), CARBON));
  return merged(parts);
}

function bikeWheel() {
  const R = WHEEL_R, parts = [
    paint(new THREE.TorusGeometry(R - 0.014, 0.0145, 10, 72), '#0d0c24'), paint(new THREE.TorusGeometry(R - 0.047, 0.0165, 6, 72).scale(1, 1, 0.75), '#2b2862'),
    paint(new THREE.TorusGeometry(R - 0.030, 0.0048, 6, 72).translate(0, 0, 0.0125), WHITE, 2), paint(new THREE.TorusGeometry(R - 0.030, 0.0048, 6, 72).translate(0, 0, -0.0125), WHITE, 2),
    paint(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 12).rotateX(Math.PI / 2), INK, 0.2),
  ];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * TAU, s = i % 2 ? 1 : -1;
    parts.push(paint(strut([Math.cos(a + 0.3 * s) * 0.02, Math.sin(a + 0.3 * s) * 0.02, s * 0.03], [Math.cos(a) * (R - 0.055), Math.sin(a) * (R - 0.055), 0], 0.0022, 0.0022, 4), '#cfd4ff', 0.45));
  }
  return merged(parts).rotateY(Math.PI / 2);
}

// Hips, back, arms, head and helmet. Origin at the hips.
function riderTorso() {
  const { hipY, hipZ } = RIG, back = [
    [0.905, -0.285, 0.02, 0.02], [0.92, -0.29, 0.095, 0.06], [0.955, -0.275, 0.152, 0.10], [1.0, -0.225, 0.168, 0.118], [1.055, -0.15, 0.156, 0.112], [1.115, -0.06, 0.143, 0.104],
    [1.175, 0.03, 0.150, 0.106], [1.23, 0.105, 0.172, 0.106], [1.275, 0.165, 0.182, 0.094], [1.305, 0.21, 0.150, 0.074], [1.325, 0.24, 0.085, 0.06], [1.35, 0.272, 0.052, 0.054], [1.385, 0.305, 0.047, 0.05]];
  const parts = [
    paint(loft(back.slice(0, 5), 26), NAVY), paint(loft(back.slice(4, 11), 26), YELLOW), paint(loft(back.slice(10), 18), SKIN),
    paint(blob(0.088, 0, 1.415, 0.352, 0.86, 1.16, 1.02), SKIN), paint(blob(0.017, 0, 1.392, 0.443, 0.8, 1, 1.1), SKIN),
    paint(new THREE.SphereGeometry(0.122, 30, 16, 0, TAU, 0, Math.PI * 0.54).scale(0.84, 0.90, 1.30).rotateX(0.30).translate(0, 1.447, 0.325), (x, y, z) => (Math.abs(Math.abs(x) - 0.034) < 0.011 && z < 0.42 && y > 1.47 ? CARBON : Math.abs(x) < 0.012 ? RED : WHITE)),
    paint(loft([[1.470, 0.235, 0.070, 0.045], [1.452, 0.190, 0.050, 0.030], [1.438, 0.160, 0.020, 0.014], [1.435, 0.155, 0.003, 0.003]], 16), WHITE),
    paint(new THREE.SphereGeometry(0.098, 22, 8, 0.32, Math.PI - 0.64, Math.PI * 0.40, Math.PI * 0.17).scale(0.95, 1.05, 1.06).translate(0, 1.418, 0.352), '#3fc4ff', 0.55),       // glasses
    paint(new THREE.TorusGeometry(0.157, 0.006, 6, 40).scale(1, 0.72, 1).rotateX(Math.PI / 2 - 0.62).rotateX(-Math.PI / 2).translate(0, 1.052, -0.150), WHITE),
  ];
  const pin = (g, x) => g.rotateX(-2.18).translate(x, 1.178, -0.158);       // race number, flat on the lower back
  parts.push(paint(pin(box(0.15, 0.115, 0.012), 0), WHITE), paint(pin(box(0.016, 0.07, 0.018), -0.026), CARBON), paint(pin(box(0.016, 0.07, 0.018), 0.026), CARBON));
  for (const s of [-1, 1]) {
    const shoulder = [s * 0.172, 1.268, 0.172], elbow = [s * 0.236, 1.055, 0.262], wrist = [s * 0.208, 0.985, 0.455];
    const mid = shoulder.map((v, i) => lerp(v, elbow[i], 0.62));
    parts.push(paint(blob(0.064, ...shoulder), YELLOW), paint(strut(shoulder, mid, 0.058, 0.050, 14), YELLOW), paint(strut(mid, elbow, 0.042, 0.035, 14), SKIN), paint(blob(0.036, ...elbow), SKIN),
      paint(strut(elbow, wrist, 0.037, 0.025, 14), SKIN), paint(blob(0.034, s * 0.206, 0.972, 0.482, 0.95, 0.85, 1.45), WHITE));
  }
  return merged(parts).translate(0, -hipY, -hipZ);
}

const thigh = () => { const l = RIG.thigh, g = loft([[0.05, -0.01, 0.02, 0.02], [0.035, -0.005, 0.062, 0.07], [0, 0, 0.080, 0.090], [-0.09, 0.006, 0.079, 0.088], [-0.2, 0.012, 0.068, 0.076], [-0.255, 0.012, 0.062, 0.068], [-0.275, 0.011, 0.0605, 0.066], [-0.31, 0.010, 0.056, 0.061], [-l + 0.05, 0.004, 0.047, 0.05], [-l, 0.004, 0.046, 0.048], [-l - 0.035, 0.002, 0.03, 0.03], [-l - 0.046, 0, 0.004, 0.004]], 18);
  return paint(g, (x, y) => (y > -0.255 ? NAVY : y > -0.275 ? YELLOW : SKIN)); };
const shin = () => { const l = RIG.shin, g = loft([[0.03, 0, 0.01, 0.01], [0.015, 0.004, 0.038, 0.04], [-0.03, 0, 0.044, 0.046], [-0.10, -0.014, 0.050, 0.058], [-0.17, -0.018, 0.047, 0.056], [-0.26, -0.010, 0.035, 0.040], [-0.285, -0.008, 0.033, 0.037], [-0.302, -0.007, 0.032, 0.036], [-0.35, -0.002, 0.027, 0.030], [-l, 0, 0.028, 0.032], [-l - 0.03, 0, 0.02, 0.02]], 16);
  return paint(g, (x, y) => (y > -0.285 ? SKIN : y > -0.302 ? RED : WHITE)); };
const shoe = () => { const g = loft([[-0.045, -0.085, 0.006, 0.006], [-0.042, -0.075, 0.030, 0.034], [-0.040, -0.03, 0.036, 0.042], [-0.050, 0.05, 0.040, 0.033], [-0.060, 0.12, 0.043, 0.024], [-0.066, 0.165, 0.028, 0.015], [-0.068, 0.178, 0.004, 0.004]], 14);
  return merged([paint(g, (x, y, z) => (y < -0.075 ? CARBON : z > 0.02 && z < 0.045 ? RED : WHITE)), paint(box(0.075, 0.018, 0.075, 0, -0.092, 0.115), CARBON)]); };

// ---------- the arrival ship: an ordinary, elegant transport ----------

// Cross-sections of its hull from stern to bow: z, half-width, top, bottom, squareness, and how far the
// upper lip leans forward. The road leaves the open bow along +z; y = 0 is the hangar deck, z = 0 is where
// the rider waits.
const HULL = [[-27, 0.10, 2.25, 1.95, 2, 0], [-26, 0.75, 2.75, 1.35, 2, 0], [-23.5, 1.75, 3.5, 0.55, 2.1, 0], [-20, 2.75, 4.25, -0.3, 2.2, 0], [-16, 3.6, 4.95, -1.05, 2.4, 0], [-12, 4.1, 5.4, -1.5, 2.6, 0.3], [-8, 4.25, 5.6, -1.6, 2.8, 0.8], [-4.5, 4.0, 5.45, -1.35, 3, 1.4], [BAY.lip - 0.7, 3.45, 5.05, -0.85, 3.3, 2.0], [BAY.lip, 3.12, 4.78, -0.62, 3.5, 2.2]];

function hullPoint(row, a, out, grow = 1) {
  const [z, w, top, low, square, lean] = row, c = Math.cos(a), k = Math.sin(a), h = (top - low) / 2, p = 2 / square, y = Math.sign(k) * Math.abs(k) ** p;
  return out.set(Math.sign(c) * Math.abs(c) ** p * w * grow, (top + low) / 2 + y * h * grow, z + lean * (y * 0.5 + 0.1));
}
// The section at any z, smoothly between the given ones.
function hullAt(z) {
  let i = 1;
  while (i < HULL.length - 1 && HULL[i][0] < z) i++;
  const at = (k, j) => HULL[clamp(k, 0, HULL.length - 1)][j], t = clamp((z - at(i - 1, 0)) / (at(i, 0) - at(i - 1, 0)), 0, 1);
  return [z, ...[1, 2, 3, 4, 5].map((j) => { const a = at(i - 2, j), b = at(i - 1, j), c = at(i, j), d = at(i + 1, j); return Math.max(0.05 - (j === 3 ? 9 : 0), 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t)); })];
}
// Skin a run of rings of points. `hex(row, side)` colours each panel.
function skin(rings, hex, glow = 0, flatten = false) {
  const at = [], colour = [], sides = rings[0].length, c = new THREE.Color(), g = new THREE.BufferGeometry(), index = [], pos = [];
  rings.forEach((ring) => ring.forEach((p) => pos.push(p.x, p.y, p.z)));
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < sides - 1; k++) { const u = i * sides + k; index.push(u, u + 1, u + sides, u + 1, u + sides + 1, u + sides); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const normal = g.attributes.normal;                          // close the seam where the first and last side meet
  if (rings[0][0].distanceTo(rings[0][sides - 1]) < 1e-3) for (let i = 0; i < rings.length; i++) {
    const a = i * sides, b = a + sides - 1, n = new THREE.Vector3(normal.getX(a) + normal.getX(b), normal.getY(a) + normal.getY(b), normal.getZ(a) + normal.getZ(b)).normalize();
    normal.setXYZ(a, n.x, n.y, n.z); normal.setXYZ(b, n.x, n.y, n.z);
  }
  const flat = g.toNonIndexed(), n = flat.attributes.position.count;
  g.dispose();
  if (flatten) flat.computeVertexNormals();
  for (let i = 0; i < n; i++) { const quad = Math.floor(i / 6); c.set(hex(Math.floor(quad / (sides - 1)), quad % (sides - 1))); colour.push(c.r, c.g, c.b); at.push(glow); }
  flat.setAttribute('color', new THREE.Float32BufferAttribute(colour, 3));
  flat.setAttribute('aGlow', new THREE.Float32BufferAttribute(at, 1));
  return flat;
}

function starship() {
  const PEARL = '#b4badb', DARK = '#1d1f47', STEEL = '#8d93bd', sides = 72, V = () => new THREE.Vector3(), parts = [];
  const ring = (row, grow) => Array.from({ length: sides + 1 }, (_, k) => hullPoint(row, (k / sides) * TAU, V(), grow));
  const rows = Array.from({ length: 54 }, (_, i) => hullAt(lerp(HULL[0][0], BAY.lip, i / 53)));
  // Pearl above, dark keel below, meeting in a clean line.
  parts.push(skin(rows.map((r) => ring(r)), (i, k) => { const a = (k + 0.5) / sides; return a > 0.56 && a < 0.94 ? DARK : PEARL; }));
  // The mouth: a chequered band round the lip, a lit edge, then the hangar.
  const band = [0, 0.28, 0.56].map((d) => ring(hullAt(BAY.lip - 0.95 + d), 1.006));
  parts.push(skin(band, (i, k) => ((Math.floor(k / 2) + i) % 2 ? '#0d0c24' : '#f4f1ff'), 0.55));
  const bay = (z, grow = 1) => [z, BAY.x * grow, (BAY.top + 0.3) * grow - 0.3, -0.34, 6, 2.2 * smooth(-6, BAY.lip, z)];
  parts.push(skin([ring(HULL[HULL.length - 1]), ring(bay(BAY.lip))], () => '#ffd23f', 0.8));
  parts.push(skin([BAY.lip, -2.6, -4.4, -6.2, -8, -9.8, -BAY.deep].map((z) => ring(bay(z))), (i, k) => { const a = k / sides; return a > 0.60 && a < 0.90 ? '#4a4d80' : i % 2 ? '#a7acd2' : '#bcc1e2'; }, -1));
  parts.push(paint(box(BAY.x * 2, BAY.top + 0.4, 0.1, 0, BAY.top / 2 - 0.1, -BAY.deep), '#a7acd2', -1), paint(box(2.6, 2.4, 0.06, 0, 1.2, -BAY.deep + 0.1), DARK, -1), paint(box(2.7, 0.05, 0.08, 0, 2.45, -BAY.deep + 0.12), '#4cc9f0', 1));
  for (let i = 0; i < 5; i++) {                                // hoops of light along the hangar
    const z = -10.2 + i * 1.85, hoop = Array.from({ length: 41 }, (_, k) => hullPoint(bay(z, 0.985), lerp(-0.10, Math.PI + 0.10, k / 40), V()));
    parts.push(paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoop), 60, 0.045, 5), '#ffe3b4', 1));
  }
  for (const s of [-1, 1]) parts.push(paint(box(0.08, 0.05, BAY.deep - 1.2, s * 1.35, -0.16, -BAY.deep / 2 - 0.7), '#4cc9f0', 1));
  // A blade of dark glass along the spine, and two light lines from bow to stern.
  const glass = Array.from({ length: 26 }, (_, i) => { const u = i / 25, z = lerp(-19, -3.4, u), h = hullAt(z), swell = Math.sin(Math.PI * u ** 0.8) ** 0.7; return Array.from({ length: 19 }, (_, k) => { const a = (k / 18) * Math.PI; return new THREE.Vector3(Math.cos(a) * 1.05 * swell, h[2] - 0.22 + Math.sin(a) * 0.85 * swell, z + h[5] * 0.6); }); });
  parts.push(skin(glass, (i) => (i % 5 === 4 ? STEEL : '#10214a')));
  const line = (a, z0, z1, r, hex, glow, grow = 1.004) => parts.push(paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 30 }, (_, i) => hullPoint(hullAt(lerp(z0, z1, i / 29)), a, V(), grow))), 90, r, 6), hex, glow));
  for (const a of [0.36, Math.PI - 0.36]) line(a, -25.5, -2.6, 0.045, '#ffd23f', 1);
  for (const a of [-0.36, Math.PI + 0.36]) line(a, -25, -3, 0.03, '#4cc9f0', 1);
  // Swept wings carrying slim engine pods.
  for (const s of [-1, 1]) {
    const wing = Array.from({ length: 15 }, (_, i) => { const u = i / 14, x = lerp(3.0, 9.4, u), front = lerp(-9.5, -20.4, u ** 0.85), back = lerp(-21, -23.6, u), y = 1.1 - u * u * 1.3, thick = lerp(0.42, 0.09, u ** 0.6);
      return Array.from({ length: 21 }, (_, k) => { const a = (k / 20) * TAU, c = Math.cos(a); return new THREE.Vector3(s * x, y + Math.sin(a) * thick * (0.55 + 0.45 * c), (front + back) / 2 + c * (front - back) / 2); }); });
    parts.push(skin(wing, (i, k) => (i > 11 ? '#ffd23f' : k > 9 ? DARK : PEARL), -1));
    const pod = [[-27.2, 0.42], [-26.6, 0.58], [-24, 0.72], [-21, 0.66], [-18.6, 0.40], [-17.4, 0.05]].map(([z, q]) => Array.from({ length: 25 }, (_, k) => new THREE.Vector3(s * 9.4 + Math.cos((k / 24) * TAU) * q, -0.2 + Math.sin((k / 24) * TAU) * q, z)));
    parts.push(skin(pod, (i) => (i === 0 ? DARK : PEARL), -1), paint(new THREE.CircleGeometry(0.38, 24).rotateY(Math.PI).translate(s * 9.4, -0.2, -27.12), '#a8e2ff', 1), paint(new THREE.TorusGeometry(0.44, 0.04, 6, 30).translate(s * 9.4, -0.2, -27.2), '#ffd23f', 1));
    parts.push(paint(blob(0.11, s * 9.95, -0.1, -20), s > 0 ? '#5dffa6' : '#ff5a70', 2));
  }
  return merged(parts);
}

// The drive: a great spoked wheel round the stern, turning about z. A nod to what it carries.
function driveWheel() {
  const R = 6.6, parts = [paint(new THREE.TorusGeometry(R, 0.24, 12, 120).scale(1, 1, 1.9), '#b4badb', -1), paint(new THREE.TorusGeometry(R - 0.26, 0.05, 6, 120), '#9fe0ff', 1), paint(new THREE.TorusGeometry(R + 0.25, 0.035, 6, 120), '#ffd23f', 1), paint(new THREE.TorusGeometry(3.0, 0.13, 8, 72).scale(1, 1, 1.6), '#1d1f47', -1)];
  for (let i = 0; i < 28; i++) { const a = (i / 28) * TAU, b = a + (i % 2 ? 0.55 : -0.55); parts.push(paint(strut([Math.cos(b) * 3.05, Math.sin(b) * 3.05, i % 2 ? 0.16 : -0.16], [Math.cos(a) * (R - 0.2), Math.sin(a) * (R - 0.2), 0], 0.03, 0.03, 5), '#cfd6f6', -1)); }
  return merged(parts);
}

// ---------- the horizon ship: short, broad and armoured, built for one crossing ----------

// Its bay opens through a blunt heat shield, on the same deck and to the same size as the arrival ship's, so
// the road, the rider and the camera treat both alike. Sections: z, half-width, top, bottom, corner cut.
const BLOCK = [[-19.6, 3.3, 5.2, -1.2, 1.3], [-18.2, 4.3, 6.1, -2.1, 1.7], [-12, 5.0, 6.6, -2.6, 2.0], [-6, 5.1, 6.7, -2.7, 2.0], [-3.4, 4.8, 6.4, -2.4, 1.9]];
const RING_Z = -5.5, RING_R = 8.7, MID_Y = 2.05;

function horizonShip() {
  const PLATE = '#5a5566', DARK = '#2c2936', BRONZE = '#8f5638', RIB = '#8b8595', SEAM = '#ff8a35', parts = [];
  const octagon = ([z, w, top, low, c], grow = 0) => [[1, 0, 1], [1, 1, 0], [-1, 1, 0], [-1, 0, 1], [-1, 0, 0], [-1, 1, 1], [1, 1, 1], [1, 0, 0], [1, 0, 1]].map(([s, cutX, up], i) => {
    const high = i < 4 || i === 8, x = cutX ? w - c : w, y = high ? (cutX ? top : top - c) : cutX ? low : low + c;
    return new THREE.Vector3(s * (x + grow * (cutX ? 0.6 : 1)), y + (high ? 1 : -1) * grow * (cutX ? 1 : 0.6), z);
  });
  const at = (z) => { let i = 1; while (i < BLOCK.length - 1 && BLOCK[i][0] < z) i++; const k = clamp((z - BLOCK[i - 1][0]) / (BLOCK[i][0] - BLOCK[i - 1][0]), 0, 1); return [z, ...[1, 2, 3, 4].map((j) => lerp(BLOCK[i - 1][j], BLOCK[i][j], k))]; };
  const hoop = (z0, z1, inner, outer, hex, glow) => parts.push(skin([octagon(at(z0), inner), octagon(at(z0), outer), octagon(at(z1), outer), octagon(at(z1), inner)], () => hex, glow, true));

  parts.push(skin(BLOCK.map((b) => octagon(b)), (i, k) => (k > 3 && k < 7 ? DARK : k === 1 ? '#4a4656' : PLATE), 0, true));
  parts.push(skin([octagon([-19.6, 0.1, 2.1, 1.9, 0.05]), octagon(BLOCK[0])], () => DARK, 0, true));
  // The shield: a blunt, tiled face sloping back from the mouth.
  const mouth = [BAY.lip, 2.78, 4.42, -0.36, 0.45];
  parts.push(skin([octagon([-4.3, 5.0, 6.6, -2.6, 1.9]), octagon([-3.5, 6.5, 7.9, -3.9, 2.5]), octagon([-2.5, 6.6, 8.0, -4.0, 2.5]), octagon([-1.55, 5.5, 7.0, -2.9, 2.1]), octagon([BAY.lip, 3.9, 5.5, -1.45, 1.3]), octagon(mouth)], (i, k) => (i === 1 ? RIB : i < 1 ? DARK : (i + k) % 2 ? BRONZE : '#7a4630'), 0, true));
  hoop(-4.75, -4.55, 0, 0.10, SEAM, 2);
  for (const [grow, z] of [[1.72, -2.42], [0.62, -1.42]]) {     // glowing joints between the rows of tiles
    const o = octagon([z, 4.86, 6.36, -2.3, 1.85], grow);
    for (let i = 0; i < 8; i++) parts.push(paint(strut(o[i].toArray(), o[i + 1].toArray(), 0.055, 0.055, 6), SEAM, 2));
  }
  // Chequered lip, then the hangar.
  for (let i = 0; i < 15; i++) for (let j = 0; j < 2; j++) parts.push(paint(box(0.38, 0.32, 0.10, -2.66 + i * 0.38, 4.62 + j * 0.32, BAY.lip - 0.01), (i + j) % 2 ? '#0d0c24' : '#e9e4ee', 0.5));
  for (const s of [-1, 1]) for (let i = 0; i < 12; i++) for (let j = 0; j < 2; j++) parts.push(paint(box(0.32, 0.38, 0.10, s * (2.98 + j * 0.32), 0.05 + i * 0.38, BAY.lip - 0.01), (i + j) % 2 ? '#0d0c24' : '#e9e4ee', 0.5));
  const room = [BAY.lip, -4.3, -7.8, -BAY.deep].map((z) => octagon([z, BAY.x + 0.05, 4.42, -0.34, 0.45]));
  parts.push(skin(room, (i, k) => (k === 5 ? '#3a3644' : i % 2 ? '#7d7788' : '#918a9a'), -1, true), paint(box(5.5, 4.8, 0.1, 0, 2, -BAY.deep), '#6a6474', -1), paint(box(2.6, 2.6, 0.08, 0, 1.2, -BAY.deep + 0.1), DARK, -1));
  for (let i = 0; i < 4; i++) {                                // heavy frames along the hangar, each with a lamp strip
    const z = -10 + i * 2.5, o = octagon([z, BAY.x - 0.10, 4.27, -0.34, 0.45]);
    for (const k of [0, 1, 2, 3, 7]) parts.push(paint(strut(o[k].toArray(), o[k + 1].toArray(), 0.13, 0.13, 6), '#4a4555', -1));
    parts.push(paint(box(3.6, 0.05, 0.16, 0, 4.12, z), '#ffc98a', 1));
    for (const s of [-1, 1]) parts.push(paint(box(0.05, 2.2, 0.12, s * (BAY.x - 0.24), 2.1, z), '#ffc98a', 1));
  }
  for (const s of [-1, 1]) parts.push(paint(box(0.08, 0.05, BAY.deep - 1.4, s * 1.35, -0.16, -BAY.deep / 2 - 0.8), '#ff8a35', 1));

  // The cage: three great ribs and the bars that tie them, with seams glowing between.
  for (const z of [-16.4, -12.2, -8.2]) hoop(z - 0.42, z + 0.42, -0.05, 0.52, RIB, -1);
  for (const k of [0, 1, 2, 3, 4, 5, 6, 7]) for (let i = 0; i < 2; i++) { const p = octagon(at([-16.8, -12, -7.8][i]), 0.42)[k], o = octagon(at([-16.8, -12, -7.8][i + 1]), 0.42)[k]; parts.push(paint(strut(p.toArray(), o.toArray(), 0.16, 0.16, 6), RIB, -1)); }
  for (const z of [-17.5, -14.3, -10.2, -6.6]) hoop(z - 0.07, z + 0.07, 0, 0.06, SEAM, 2);
  for (const s of [-1, 1]) for (const y of [0.9, 3.2]) parts.push(paint(box(0.10, 0.12, 11.5, s * 5.04, y, -11.6), SEAM, 2));
  // Four broad engines, and three radiator fins set like the legs of a Y.
  for (const x of [-1.75, 1.75]) for (const y of [0.25, 3.75]) {
    parts.push(paint(new THREE.CylinderGeometry(1.15, 1.72, 2.5, 28, 1, true).rotateX(-Math.PI / 2).translate(x, y, -20.6), DARK, -1), paint(new THREE.TorusGeometry(1.70, 0.14, 8, 36).translate(x, y, -21.8), RIB, -1), paint(new THREE.CircleGeometry(1.35, 28).rotateY(Math.PI).translate(x, y, -20.9), '#ffb070', 4), paint(new THREE.TorusGeometry(1.36, 0.05, 6, 32).translate(x, y, -21.3), SEAM, 2));
  }
  for (const turn of [0, 1, 2]) {
    const fin = (g) => g.translate(0, -MID_Y, 0).rotateZ((turn / 3) * TAU).translate(0, MID_Y, 0), foot = turn ? 6.4 : 6.5, tip = turn ? 9.9 : 10.0, low = -18.6, high = -9.6;
    const edge = new THREE.Shape([[low, foot - 1.2], [high, foot - 1.2], [high - 2.6, tip], [low + 0.6, tip]].map(([z, y]) => new THREE.Vector2(z, y)));
    for (const x of [-0.34, 0.34]) parts.push(paint(fin(facets(new THREE.ExtrudeGeometry(edge, { depth: 0.10, bevelEnabled: false })).rotateY(-Math.PI / 2).translate(x + 0.05, 0, 0)), '#3b3646', -1));
    for (let i = 0; i < 7; i++) { const u = i / 6, z0 = lerp(low + 0.9, high - 1.6, u), z1 = lerp(low + 1.1, high - 3.2, u); for (const x of [-0.42, 0.42]) parts.push(paint(fin(strut([x, foot - 0.4, z0], [x, tip - 0.3, z1], 0.035, 0.035, 5)), SEAM, 2)); }
    parts.push(paint(fin(strut([0, tip, low + 0.6], [0, tip, high - 2.6], 0.16, 0.16, 8)), RIB, -1), paint(fin(strut([0, tip, high - 2.6], [0, foot - 0.6, high - 0.3], 0.16, 0.16, 8)), RIB, -1));
  }
  return merged(parts);
}

// The ring that raises the field, turning about z. Spent, it is drawn in close round the hull and goes dark.
function fieldRing() {
  const R = RING_R, parts = [paint(new THREE.TorusGeometry(R, 0.20, 10, 120).scale(1, 1, 2.0), '#5a5566', -1), paint(new THREE.TorusGeometry(R - 0.24, 0.10, 8, 120), '#8f7bff', 3), paint(new THREE.TorusGeometry(R + 0.20, 0.06, 6, 120), '#7fd8ff', 3)];
  for (let i = 0; i < 12; i++) {
    const turn = (g) => g.rotateZ((i / 12) * TAU);
    parts.push(paint(turn(box(0.95, 1.7, 1.25, R + 0.05, 0, 0)), i % 3 ? '#4a4656' : '#8f5638', -1), paint(turn(box(0.12, 1.1, 0.28, R - 0.46, 0, 0)), '#a9c8ff', 3), paint(turn(box(0.10, 0.9, 1.30, R + 0.50, 0, 0)), '#7fd8ff', 3), paint(turn(box(0.7, 0.24, 1.32, R + 0.05, 0.62, 0)), '#8b8595', -1), paint(turn(box(0.7, 0.24, 1.32, R + 0.05, -0.62, 0)), '#8b8595', -1));
  }
  return merged(parts);
}

// Half of the armoured door, hung at its outer edge so that it can run shut across the mouth.
function bayDoor(side) {
  const w = 2.74, parts = [paint(box(w, 4.76, 0.26, -side * w / 2, 0, 0), '#7a4630'), paint(box(0.09, 4.76, 0.32, -side * (w - 0.05), 0, 0), '#ff8a35', 2)];
  for (let i = 0; i < 4; i++) parts.push(paint(box(w - 0.3, 0.18, 0.40, -side * w / 2, -1.8 + i * 1.2, 0), '#8b8595', -1));
  return merged(parts);
}

// ---------- race furniture ----------

const GUN = '#6b6f9c';
const railPost = () => merged([paint(box(0.05, 0.34, 0.05, 0, 0.12, 0), GUN), paint(box(0.075, 0.07, 0.13, 0, 0.31, 0), INK, 1)]);

// A distance marker: a floating pylon with one to four bars, for a fifth to four fifths of the leg.
function marker() {
  const parts = [paint(facets(new THREE.CylinderGeometry(0.10, 0.20, 0.5, 6).translate(0, 0.05, 0)), GUN), paint(box(0.05, 1.5, 0.05, 0, 1.0, 0), GUN), paint(facets(new THREE.OctahedronGeometry(0.19).scale(1, 1.35, 1).translate(0, 2.0, 0)), INK, 1), paint(new THREE.TorusGeometry(0.30, 0.018, 6, 28).rotateX(Math.PI / 2).translate(0, 0.02, 0), INK, 1)];
  for (let i = 0; i < 4; i++) parts.push(paint(box(0.34, 0.075, 0.075, 0, 0.62 + i * 0.24, 0), INK, 2 + i));      // shown when i < count
  return merged(parts);
}

// A finish arch across the road for each kind of stage; the last one is for a stage not yet known.
function finishArch(type) {
  const w = 2.15, parts = [], tube = (pts, r, hex, glow) => paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 60, r, 8), hex, glow);
  for (const s of [-1, 1]) {
    parts.push(paint(facets(new THREE.CylinderGeometry(0.20, 0.34, 0.5, 8).translate(s * w, -0.12, 0)), GUN));
    if (type !== 2) parts.push(paint(box(0.24, 3.4, 0.24, s * w, 1.7, 0), GUN), paint(box(0.06, 3.2, 0.06, s * (w - 0.15), 1.75, 0.10), INK, 1), paint(box(0.06, 3.2, 0.06, s * (w - 0.15), 1.75, -0.10), INK, 1));
  }
  if (type === 0) {                                            // sprint: a flat banner, for speed
    parts.push(paint(box(4.8, 0.16, 0.34, 0, 3.42, 0), GUN), paint(box(4.8, 0.16, 0.34, 0, 4.32, 0), GUN), paint(box(4.7, 0.06, 0.38, 0, 3.30, 0), INK, 1), paint(box(4.7, 0.06, 0.38, 0, 4.44, 0), INK, 1));
    for (let i = 0; i < 32; i++) { const col = i % 16, row = i >> 4; parts.push(paint(box(0.29, 0.36, 0.12, -2.175 + col * 0.29, 3.69 + row * 0.36, 0), (col + row) % 2 ? '#0c0b22' : '#f4f1ff', 2)); }
  } else if (type === 1) {                                     // hilly: rollers
    const wave = (y, k) => Array.from({ length: 25 }, (_, i) => { const u = i / 24; return [lerp(-w - 0.1, w + 0.1, u), y + k * (0.42 * Math.sin(u * TAU * 2 - Math.PI / 2) + 0.42), 0]; });
    parts.push(tube(wave(3.35, 1), 0.10, GUN, 0), tube(wave(3.52, 1), 0.055, INK, 1), tube(wave(3.20, 0.62), 0.04, INK, 1));
    for (let i = 0; i < 9; i++) { const u = (i + 0.5) / 9; parts.push(paint(strut([lerp(-w, w, u), 3.2 + 0.62 * (0.42 * Math.sin(u * TAU * 2 - Math.PI / 2) + 0.42), 0], [lerp(-w, w, u), 3.4 + 0.42 * Math.sin(u * TAU * 2 - Math.PI / 2) + 0.42, 0], 0.025), GUN)); }
  } else if (type === 2) {                                     // mountain: a summit
    for (const s of [-1, 1]) parts.push(paint(facets(strut([s * w, 0, 0], [s * 1.75, 3.0, 0], 0.17, 0.15, 6)), GUN), paint(facets(strut([s * 1.75, 3.0, 0], [0, 5.5, 0], 0.15, 0.10, 6)), GUN), paint(strut([s * (w - 0.17), 0.1, 0.1], [s * 1.6, 3.0, 0.1], 0.035), INK, 1), paint(strut([s * 1.6, 3.0, 0.1], [0, 5.25, 0.1], 0.035), INK, 1), paint(strut([s * 1.75, 3.05, 0], [s * 0.85, 3.05, 0], 0.05), GUN), paint(strut([s * 1.7, 3.1, 0.08], [s * 0.95, 4.0, 0.08], 0.03), INK, 1), paint(strut([s * 0.95, 4.0, 0.08], [s * 0.55, 3.45, 0.08], 0.03), INK, 1));
    parts.push(paint(facets(new THREE.ConeGeometry(0.62, 0.95, 4).rotateY(Math.PI / 4).scale(1, 1, 0.45).translate(0, 5.2, 0)), '#ffffff', 2), paint(strut([-0.9, 3.05, 0], [0.9, 3.05, 0], 0.05), GUN));
  } else {                                                     // unknown: a bare light frame
    parts.push(paint(new THREE.TorusGeometry(w, 0.07, 8, 48, Math.PI).translate(0, 3.35, 0), GUN), paint(new THREE.TorusGeometry(w - 0.14, 0.035, 8, 48, Math.PI).translate(0, 3.35, 0), INK, 1));
  }
  return merged(parts);
}

// Two-sided strip of `count` cross-sections, each with a vertex at every x in `cols`. Centres are filled in later.
function strip(count, vectorName, cols = [-1, 1]) {
  const g = new THREE.BufferGeometry(), c = cols.length, index = [], uv = new Float32Array(count * c * 2);
  const dynamic = (size) => new THREE.BufferAttribute(new Float32Array(count * c * size), size).setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < c; k++) {
      uv[(i * c + k) * 2] = cols[k];
      if (i < count - 1 && k < c - 1) { const at = i * c + k; index.push(at, at + 1, at + c, at + 1, at + c + 1, at + c); }
    }
  }
  g.setIndex(index);
  g.setAttribute('position', dynamic(3));
  g.setAttribute(vectorName, dynamic(3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aAt', dynamic(2));
  g.userData.cols = c;
  return g;
}

function setCross(g, name, i, centre, vector, at, length) {
  const c = g.userData.cols;
  for (let k = i * c; k < (i + 1) * c; k++) {
    g.attributes.position.setXYZ(k, centre.x, centre.y, centre.z);
    g.attributes[name].setXYZ(k, vector.x, vector.y, vector.z);
    g.attributes.aAt.setXY(k, at, length);
  }
}

function touch(g, name) {
  g.attributes.position.needsUpdate = g.attributes[name].needsUpdate = g.attributes.aAt.needsUpdate = true;
}

// ---------- the scene ----------

export async function createScene(canvas, { onCue } = {}) {
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: true, stencil: false, powerPreference: 'high-performance' });
  } catch { gl = null; }
  const noWebGL = (cause) => Object.assign(new Error('WebGL2 is not available', { cause }), { code: 'NO_WEBGL' });
  if (!gl || gl.isContextLost()) throw noWebGL();
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: false, alpha: false });
  } catch (error) { throw noWebGL(error); }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  renderer.setClearColor(lin(SPACE), 1);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(FOV, 1, 0.25, 9000);
  scene.add(camera);
  const system = new THREE.Group(), sky = new THREE.Group();   // the solar system; things that follow the camera
  scene.add(system, sky);
  const owned = [];                                            // everything destroy() must dispose
  const own = (thing) => { owned.push(thing); return thing; };
  const time = { value: 10 }, gain = { value: 1 }, px = { value: 900 }, viewH = { value: 900 };        // shared uniforms
  const starCol = { value: lin(YELLOW) }, sun = { value: new THREE.Vector3(-3000, 2000, 3000) };
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), m4 = new THREE.Matrix4(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0), euler = new THREE.Euler();

  const material = (vertexShader, fragmentShader, uniforms, extra) => own(new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, ...extra }));
  const ADD = { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false };
  function mesh(geometry, mat, parent = scene, order = 0) {
    const m = new THREE.Mesh(geometry, mat);
    m.frustumCulled = false;
    m.renderOrder = order;
    parent.add(m);
    return m;
  }

  // ---------- post-processing ----------

  const target = own(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }));
  const composer = own(new EffectComposer(renderer, target));
  const bloom = own(new UnrealBloomPass(new THREE.Vector2(4, 4), 0.55, 0.62, 0.72));
  // One bad pixel (NaN on some drivers) would be smeared over the whole frame by the blur, so clean it first.
  bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace(
    'vec4 texel = texture2D( tDiffuse, vUv );', 'vec4 texel = texture2D( tDiffuse, vUv ); texel = any( isnan( texel ) ) ? vec4( 0. ) : clamp( texel, 0., 40. );');
  const grade = own(new ShaderPass(GRADE)), output = own(new OutputPass());
  [new RenderPass(scene, camera), bloom, grade, output].forEach((pass) => composer.addPass(pass));
  grade.uniforms.tGlow.value = bloom.renderTargetsVertical[1].texture;

  // ---------- baking ----------

  const quad = own(new FullScreenQuad());
  const half = { type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping };
  const nebulaMap = own(new THREE.WebGLRenderTarget(64, 32, half));
  const nebulaBake = material(QUAD_VS, NEBULA_FS, { uA: { value: null }, uB: { value: null }, uStar: starCol,
    uAxis: { value: new THREE.Vector3() }, uOff: { value: new THREE.Vector3() }, uDensity: { value: 1 }, uScale: { value: 1.5 } }, { depthTest: false });
  const surfaceBake = material(QUAD_VS, SURFACE_FS, { uOff: { value: new THREE.Vector3() }, uType: { value: 0 }, uBands: { value: 8 } }, { depthTest: false });

  function bake(mat, into) {
    const was = renderer.getRenderTarget();
    quad.material = mat;
    renderer.setRenderTarget(into);
    quad.render(renderer);
    renderer.setRenderTarget(was);
  }

  // ---------- deep space ----------

  const tiled = { ...half, wrapT: THREE.RepeatWrapping, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter };
  const noiseMap = own(new THREE.WebGLRenderTarget(512, 512, tiled)), cloudMap = own(new THREE.WebGLRenderTarget(1024, 512, tiled));
  const noiseBake = material(QUAD_VS, TILE_FS, {}, { depthTest: false }), cloudBake = material(QUAD_VS, CLOUDS_FS, {}, { depthTest: false });
  const wispMap = own(new THREE.WebGLRenderTarget(64, 32, half));
  const wispBake = material(QUAD_VS, WISP_FS, { uA: { value: null }, uB: { value: null }, uAxis: nebulaBake.uniforms.uAxis, uOff: nebulaBake.uniforms.uOff, uScale: nebulaBake.uniforms.uScale }, { depthTest: false });
  const holeMaps = [0, 1].map(() => own(new THREE.WebGLRenderTarget(32, 32, { type: THREE.HalfFloatType, depthBuffer: false })));
  const holeBake = material(QUAD_VS, HOLE_BAKE_FS, { uHit: { value: 0 } }, { depthTest: false });
  let sharedBaked = false, holeTraced = 0;
  function bakeShared() { bake(noiseBake, noiseMap); bake(cloudBake, cloudMap); sharedBaked = true; }
  function bakeHole() {                                        // traced the first time a black hole is met
    const size = TIERS[tier].hole;
    if (holeTraced >= size) return;
    holeTraced = size;
    holeMaps.forEach((map, i) => { map.setSize(size, size); holeBake.uniforms.uHit.value = i; bake(holeBake, map); });
  }

  const blank = own(new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1));
  blank.needsUpdate = true;
  const skyU = { uNebula: { value: nebulaMap.texture }, uPanorama: { value: blank }, uMix: { value: 0 }, uLight: { value: 1 } };
  const nebula = mesh(own(new THREE.SphereGeometry(2000, 48, 32)), material(SKY_VS, SKY_FS, skyU, { side: THREE.BackSide, depthWrite: false, depthTest: false }), sky, -10);
  // Two shells of nearer gas around the system. They stay put while the backdrop travels with the camera.
  const shells = [[3900, 0, 0.8], [2500, 2.1, 1]].map(([radius, turn, power]) => {
    const m = mesh(nebula.geometry, own(new THREE.MeshBasicMaterial({ map: wispMap.texture, side: THREE.BackSide, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, opacity: power })), scene, turn ? -6 : -7);
    m.scale.setScalar(radius / 2000);
    m.rotation.set(turn * 0.2, turn, 0);
    m.userData.power = power;
    return m;
  });

  function starLayer(count, radius, spread, size, spikes, twinkle, parent, seed) {
    const rnd = seeded(seed), g = own(new THREE.BufferGeometry()), at = new Float32Array(count * 3), data = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const z = rnd() * 2 - 1, a = rnd() * TAU, r = radius * lerp(1, spread, rnd()), s = Math.sqrt(1 - z * z);
      at.set([Math.cos(a) * s * r, z * r, Math.sin(a) * s * r], i * 3);
      const spike = rnd() < spikes ? lerp(0.45, 1, rnd()) : 0;
      data.set([size * lerp(0.55, 1.5, rnd() ** 3), rnd(), spike, rnd() < 0.3 ? rnd() : rnd() * 0.25], i * 4);
    }
    g.setAttribute('position', new THREE.BufferAttribute(at, 3));
    g.setAttribute('aData', new THREE.BufferAttribute(data, 4));
    const points = new THREE.Points(g, material(STARS_VS, STARS_FS, { uTime: time, uPx: { value: 1 }, uTint: starCol, uTwinkle: { value: twinkle } }, ADD));
    points.frustumCulled = false;
    points.renderOrder = -9;
    points.userData.count = count;
    parent.add(points);
    return points;
  }
  const layers = [starLayer(11000, 1500, 1, 1.6, 0, 0.35, sky, 11), starLayer(2600, 2200, 1.4, 2.4, 0.02, 0.5, scene, 12), starLayer(1100, 1200, 1.7, 2.1, 0.03, 0.5, scene, 13)];

  const billboard = own(new THREE.PlaneGeometry(1, 1));

  // The colossal body behind everything. It travels with the camera, all but a little, so it feels immense.
  const bodyU = { uCol: starCol, uA: { value: lin(VIOLET) }, uB: { value: lin(CYAN) }, uTime: time, uPower: { value: 1 }, uNoise: { value: noiseMap.texture } };
  const bodyDir = new THREE.Vector3(0, 0.2, -1);
  const PRE = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };
  const bodies = Object.fromEntries(Object.keys(BODIES).map((kind) => {
    const m = mesh(billboard, material(BODY_VS, BODY_FS[kind], bodyU, PRE), sky, -8);
    m.scale.setScalar(2000 * Math.tan(BODIES[kind].half * DEG));
    return [kind, m];
  }));
  // The sun's glare, wider than its own picture now that it stands further off.
  const glare = mesh(billboard, material(BILL_VS, GLARE_FS, { uCol: starCol, uPower: bodyU.uPower, uSize: { value: 620 } }, ADD), sky, -8);
  let bodyKind = 'giant', bodyRoll = 0, bodySize = 1;

  // The gateway stands in the world, beyond the last planet.
  const HOLE_SIZE = 162, holeUp = new THREE.Vector3(0, 1, 0), holeU = { ...bodyU, uPower: { value: 0.9 }, uHitA: { value: holeMaps[0].texture }, uHitB: { value: holeMaps[1].texture }, uSky: { value: nebulaMap.texture }, uView: { value: new THREE.Vector2() }, uFlip: { value: 1 } };
  const hole = mesh(billboard, material(HOLE_VS, HOLE_FS, holeU, PRE), system, -1);
  hole.scale.setScalar(HOLE_SIZE * 2);

  const galaxies = new THREE.InstancedMesh(own(billboard.clone()), material(GALAXY_VS, GALAXY_FS, { uA: bodyU.uA, uB: bodyU.uB }, { ...ADD, side: THREE.DoubleSide }), 22);
  own(galaxies);
  galaxies.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(22 * 4), 4));
  galaxies.frustumCulled = false;
  galaxies.renderOrder = -9;
  sky.add(galaxies);

  const TRAFFIC = 70, trafficGeo = own(new THREE.BufferGeometry());
  {
    const rnd = seeded(61), at = [], go = [], seed = [], lanes = Array.from({ length: 7 }, () => {
      const a = rnd() * TAU, r = lerp(300, 460, rnd()), dir = new THREE.Vector3(rnd() - 0.5, (rnd() - 0.5) * 0.3, rnd() - 0.5).normalize();
      return [new THREE.Vector3(Math.cos(a) * r, lerp(-190, 130, rnd()), Math.sin(a) * r), dir.multiplyScalar(260)];
    });
    for (let i = 0; i < TRAFFIC; i++) { const [p, d] = lanes[i % 7]; at.push(p.x + (rnd() - 0.5) * 8, p.y + (rnd() - 0.5) * 8, p.z + (rnd() - 0.5) * 8); go.push(d.x, d.y, d.z); seed.push(rnd(), rnd() * 0.3 + (i % 7) * 0.08, rnd(), i % 7 < 4 ? 0 : 1); }
    trafficGeo.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    trafficGeo.setAttribute('aGo', new THREE.Float32BufferAttribute(go, 3));
    trafficGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 4));
  }
  trafficGeo.scale(2.5, 2.5, 2.5);
  trafficGeo.attributes.aGo.array.forEach((v, i, all) => { all[i] = v * 2.5; });
  const traffic = new THREE.Points(trafficGeo, material(TRAFFIC_VS, BURST_FS, { uTime: time, uPx: { value: 1 } }, ADD));
  traffic.frustumCulled = false;
  traffic.renderOrder = -5;
  scene.add(traffic);
  const cometU = { uHead: { value: new THREE.Vector3() }, uTail: { value: new THREE.Vector3(1, 0, 0) }, uW: { value: 12 }, uPower: { value: 0 }, uCol: bodyU.uB };
  const comet = mesh(billboard, material(COMET_VS, COMET_FS, cometU, { ...ADD, side: THREE.DoubleSide }), scene, -5);

  // ---------- planets (pooled) ----------

  const ball = own(new THREE.SphereGeometry(1, 160, 104)), cloudBall = own(new THREE.SphereGeometry(1, 72, 48));
  const ringGeo = own(new THREE.RingGeometry(1, 1.62, 128, 1)), finishGeo = own(new THREE.RingGeometry(1, 1.27, 128, 1));
  const theme = { value: 0 };
  const archGeos = [0, 1, 2, 3].map((type) => own(finishArch(type)));
  const PRE_DECK = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };
  const planets = Array.from({ length: MAXN }, () => {
    const map = own(new THREE.WebGLRenderTarget(TIERS.medium.map, TIERS.medium.map / 2, { ...half, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 }));
    const reveal = { value: 0 }, lane = { value: lin(YELLOW) }, group = new THREE.Group();
    system.add(group);
    const mat = material(PLANET_VS, PLANET_FS, { uMap: { value: map.texture }, uRelief: { value: 0 }, uLane: lane, uAccent: { value: lin(VIOLET) },
      uStarCol: starCol, uSun: sun, uFrom: { value: new THREE.Vector3(1, 0, 0) }, uReveal: reveal, uTime: time, uLive: { value: 0 }, uType: { value: 0 }, uTheme: theme,
      uGain: gain, uCloud: { value: 0 }, uClouds: { value: cloudMap.texture }, uRing: { value: new THREE.Vector4(0, 1, 0, 0) }, uRingR: { value: new THREE.Vector2(1, 2) }, uAt: { value: group.position } });
    const body = mesh(ball, mat, group);
    const deck = mesh(cloudBall, material(CLOUD_VS, CLOUD_FS, { ...mat.uniforms }, PRE_DECK), group, 1);
    const haloMat = material(BILL_VS, HALO_FS, { uSize: { value: 1 }, uRad: { value: 1 }, uReveal: reveal, uTime: time, uTarget: { value: 0 },
      uPulse: { value: 0 }, uLane: lane, uSun: sun, uStarCol: starCol, uGain: gain }, ADD);
    const halo = mesh(billboard, haloMat, group, 2);
    const ringMat = material(CHEQ_VS, CHEQ_FS, { uIn: { value: 1 }, uOut: { value: 2 }, uCells: { value: 64 }, uRows: { value: 2 }, uMode: { value: 0 },
      uLit: { value: 0 }, uRad: { value: 1 }, uCol: lane, uSun: sun }, { side: THREE.DoubleSide, transparent: true });
    const ring = mesh(ringGeo, ringMat, group, 1);
    const archU = { uLane: lane, uStarCol: starCol, uSun: sun, uLit: reveal, uTime: time, uLive: mat.uniforms.uLive };
    const arch = mesh(archGeos[3], material(HULL_VS, ARCH_FS, archU, { vertexColors: true, side: THREE.DoubleSide }), system);
    return { group, body, deck, arch, halo, ring, map, reveal, lane, u: mat.uniforms, hu: haloMat.uniforms, ru: ringMat.uniforms,
      at: group.position, stop: new THREE.Vector3(), r: 1, spin: 0.05, baked: '', off: new THREE.Vector3(), bands: 8, want: 0, last: false, live: 0 };
  });

  // Beacons: one bright point and a short comet tail in orbit round every won planet.
  const BEACON = 14, beaconGeo = own(new THREE.BufferGeometry());
  const beaconAt = new Float32Array(MAXN * BEACON * 3), beaconCol = new Float32Array(MAXN * BEACON * 3);
  beaconGeo.setAttribute('position', new THREE.BufferAttribute(beaconAt, 3).setUsage(THREE.DynamicDrawUsage));
  beaconGeo.setAttribute('color', new THREE.BufferAttribute(beaconCol, 3).setUsage(THREE.DynamicDrawUsage));
  const beacons = new THREE.Points(beaconGeo, material(/* glsl */`
    uniform float uPx; varying vec3 vCol; void main(){ vCol = color; vec4 v = modelViewMatrix * vec4(position, 1.);
      gl_Position = projectionMatrix * v; gl_PointSize = clamp(uPx * .34 / -v.z, 2., 22.); }`, BURST_FS, { uPx: px }, { vertexColors: true, ...ADD }));
  beacons.frustumCulled = false;
  beacons.renderOrder = 3;
  system.add(beacons);

  // ---------- road and start gate ----------

  const route = { p: Array.from({ length: ROUTE }, () => new THREE.Vector3()), t: Array.from({ length: ROUTE }, () => new THREE.Vector3()),
    u: Array.from({ length: ROUTE }, () => new THREE.Vector3(0, 1, 0)), len: new Float32Array(ROUTE), n: 6 };
  const legs = { value: Array.from({ length: MAXN }, () => lin(VIOLET)) }, ridden = { value: 0 }, legCount = { value: 6 };
  const roadGeo = own(strip(ROUTE, 'aAcross', [-1, -0.5, 0, 0.5, 1])), glowGeo = own(strip(ROUTE, 'aTan'));
  const roadMat = material(ROAD_VS, ROAD_FS, { uLegs: legs, uPos: ridden, uTime: time, uN: legCount, uW: { value: ROAD_W }, uRoll: { value: 0 }, uGain: gain },
    { side: THREE.DoubleSide, transparent: true, depthWrite: false });
  mesh(roadGeo, roadMat, system, 3);
  const glowMat = material(RIBBON_VS, GLOW_FS, { uLegs: legs, uPos: ridden, uN: legCount, uW: { value: ROAD_W * 3.2 }, uMinPx: { value: 9 }, uH: viewH, uEndOn: { value: 0.85 } }, ADD);
  mesh(glowGeo, glowMat, system, 2);
  const gate = mesh(own(new THREE.RingGeometry(3.05, 3.85, 64, 1, -0.22, Math.PI + 0.44)), material(CHEQ_VS, CHEQ_FS, { uIn: { value: 3.05 }, uOut: { value: 3.85 },
    uCells: { value: 44 }, uRows: { value: 2 }, uMode: { value: 0 }, uLit: { value: 1 }, uRad: { value: 0 }, uCol: { value: lin(YELLOW) }, uSun: sun },
  { side: THREE.DoubleSide }), system);

  // Guard rails, the lamps along them, and the distance markers.
  const railGeos = [-1, 1].map(() => own(strip(ROUTE, 'aAcross')));
  const railMat = material(ROAD_VS, RAIL_FS, { uLegs: legs, uPos: ridden, uN: legCount, uW: { value: 0.035 } }, { side: THREE.DoubleSide, transparent: true });
  railGeos.forEach((g) => mesh(g, railMat, system, 3));
  const roll = { value: 0 }, chase = { value: 0 };
  const postMat = material(POST_VS, POST_FS, { uLegs: legs, uPos: ridden, uN: legCount, uStarCol: starCol, uSun: sun, uRoll: roll, uChase: chase }, { vertexColors: true });
  function furniture(geometry, count) {
    const m = new THREE.InstancedMesh(own(geometry), postMat, count);
    geometry.setAttribute('aAt', new THREE.InstancedBufferAttribute(new Float32Array(count), 1));
    geometry.setAttribute('aPips', new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2));
    m.frustumCulled = false;
    own(m);
    system.add(m);
    return m;
  }
  const POSTS = 52, posts = furniture(railPost(), MAXN * POSTS * 2), markers = furniture(marker(), MAXN * 4 * 2);

  // ---------- the carrier ----------

  // At the start stands the ship that brought the rider here: the arrival ship on the first tour of all, and
  // after that the horizon ship that made the crossing, spent. A fresh one, charged, waits past the last planet.
  const bayGlow = { value: 1 }, hullUniforms = { uStarCol: starCol, uSun: sun, uTime: time, uBay: bayGlow }, hullMat = material(HULL_VS, HULL_FS, hullUniforms, { vertexColors: true, side: THREE.DoubleSide });
  const jets = { value: 0.5 };
  const lampAt = (craft, x, y, z, size, hex, power) => { const m = mesh(billboard, material(BILL_VS, GLINT_FS, { uCol: { value: lin(hex) }, uPower: power, uSize: { value: size } }, ADD), craft, 4); m.position.set(x, y, z); return m; };
  const [dock, carrier] = [0, 1].map(() => {
    const craft = new THREE.Group();
    craft.userData = { rest: new THREE.Matrix4(), inverse: new THREE.Matrix4(), armoured: true };
    scene.add(craft);
    return craft;
  });
  const arrival = new THREE.Group();
  dock.add(arrival);
  const drawnArrival = [mesh(own(starship()), hullMat, arrival)], driveRing = mesh(own(driveWheel()), hullMat, arrival);
  drawnArrival.push(driveRing);
  driveRing.position.set(0, 1.9, -21.2);
  for (const x of [-9.4, 9.4]) lampAt(arrival, x, -0.2, -27.5, 2.6, '#8fd0ff', jets);

  const armourGeo = own(horizonShip()), ringGeo2 = own(fieldRing()), doorGeo = [-1, 1].map((s) => own(bayDoor(s))), fieldGeo = own(new THREE.SphereGeometry(1, 72, 48).scale(10.2, 10.0, 15.5).translate(0, MID_Y, -9.5));
  const [spentShip, freshShip] = [dock, carrier].map((craft) => {
    const group = new THREE.Group(), u = { ...hullUniforms, uCharge: { value: craft === carrier ? 1 : 0 }, uSoot: { value: craft === carrier ? 0 : 1 }, uHeat: { value: 0 }, uJets: jets }, power = { value: 0 };
    craft.add(group);
    const mat = material(HULL_VS, ARMOUR_FS, u, { vertexColors: true, side: THREE.DoubleSide }), fieldU = { uTime: time, uField: { value: 0 }, uSpread: { value: 0 } };
    const drawn = [mesh(armourGeo, mat, group)];
    const ring = mesh(ringGeo2, mat, group), doors = [-1, 1].map((s, i) => { const m = mesh(doorGeo[i], mat, group); m.position.set(s * 2.76, 2.03, -1.75); return m; });
    ring.position.set(0, MID_Y, RING_Z);
    const lamps = [-1.75, 1.75].map((x) => lampAt(group, x, 2.0, -22.4, 4.2, '#ffa050', power));
    drawn.push(ring, ...doors);
    return { group, u, mat, drawn, ring, doors, lamps, power, turn: 0, field: mesh(fieldGeo, material(FIELD_VS, FIELD_FS, fieldU, ADD), group, 5), fieldU };
  });
  // Set how alive a horizon ship is: charge 0..1, how far its field has spread, how far its doors are shut, prow heat.
  function dressShip(s, charge, spread, shut, heat, dt, quiet) {
    s.u.uCharge.value = charge;
    s.u.uHeat.value = heat;
    s.turn += dt * charge * (0.10 + spread * 2.2);
    s.ring.rotation.z = s.turn;
    s.ring.scale.setScalar(lerp(0.80, 1 + spread * 0.04, smooth(0, 1, charge)));
    s.doors.forEach((d) => { d.visible = shut > 0.01; d.scale.x = Math.max(0.01, shut); });
    s.fieldU.uField.value = charge * lerp(quiet ? 0.45 : 0.75, 1.0, spread);
    s.fieldU.uSpread.value = spread;
    s.field.visible = charge > 0.02;
    s.power.value = charge * jets.value;
    for (const l of s.lamps) l.visible = charge > 0.02;
  }
  // Modelled ships and rider, once they have loaded.
  let rider = null;
  const lentSky = { uSky: { value: nebulaMap.texture }, uSkyOn: { value: 0 } };
  const bayLamps = [dock, carrier].map((craft) => lampAt(craft, 0, 2.0, 0.6, 6.5, '#ffcf8a', { value: 0.16 }));

  // ---------- rider ----------

  const ship = new THREE.Group();                              // the rider and bicycle, as one thing on the road
  scene.add(ship);
  const flameCol = { value: lin(YELLOW) }, engine = { value: 0.4 };
  const riderMat = material(RIDER_VS, RIDER_FS, { uStarCol: starCol, uSun: sun, uGlow: { value: 1.25 }, uGlowCol: flameCol }, { vertexColors: true, side: THREE.DoubleSide });
  const drawnRider = new THREE.Group();
  ship.add(drawnRider);
  const part = (geometry, x = 0, y = 0, z = 0) => { const m = mesh(geometry, riderMat, drawnRider); m.position.set(x, y, z); return m; };
  part(own(bikeFrame()));
  const crank = part(own(crankSet()), 0, RIG.bbY, RIG.bbZ), wheelGeo = own(bikeWheel());
  const wheels = [part(wheelGeo, 0, WHEEL_R, RIG.rear), part(wheelGeo, 0, WHEEL_R, RIG.front)];
  const torso = part(own(riderTorso()), 0, RIG.hipY, RIG.hipZ), legGeo = [own(thigh()), own(shin()), own(shoe())];
  const legsOf = [1, -1].map((side) => ({ side, thigh: part(legGeo[0]), shin: part(legGeo[1]), shoe: part(legGeo[2]) }));
  let turnOf = 0.6, wheelTurn = 0, cadence = 2;                // crank angle, wheel angle, radians a second

  // Set the legs to the cranks: hip and pedal are given, the knee follows.
  function pedal() {
    crank.rotation.x = turnOf;
    for (const w of wheels) w.rotation.x = wheelTurn;
    for (const l of legsOf) {
      const at = turnOf + (l.side > 0 ? 0 : Math.PI), toe = 0.16 * Math.sin(at + 0.5) + 0.12, py = RIG.bbY + Math.cos(at) * RIG.crank, pz = RIG.bbZ + Math.sin(at) * RIG.crank;
      const ay = py + 0.105 + Math.sin(toe) * RIG.foot, az = pz - Math.cos(toe) * RIG.foot + 0.01, hy = RIG.hipY - 0.035, hz = RIG.hipZ, x = l.side * RIG.hipX;
      const d = Math.min(RIG.thigh + RIG.shin - 0.004, Math.hypot(ay - hy, az - hz)), aim = Math.atan2(az - hz, hy - ay);
      const bend = Math.acos(clamp((RIG.thigh ** 2 + d * d - RIG.shin ** 2) / (2 * RIG.thigh * d), -1, 1)), up = aim + bend;
      const ky = hy - Math.cos(up) * RIG.thigh, kz = hz + Math.sin(up) * RIG.thigh;
      l.thigh.position.set(x, hy, hz); l.thigh.rotation.x = -up;
      l.shin.position.set(x, ky, kz); l.shin.rotation.x = -Math.atan2(az - kz, ky - ay);
      l.shoe.position.set(x, ay, az); l.shoe.rotation.x = toe - 0.06;
    }
    torso.rotation.set(Math.cos(turnOf * 2) * 0.006, 0, Math.sin(turnOf) * 0.022);
    torso.position.y = RIG.hipY + Math.cos(turnOf * 2) * 0.003;
    if (rider) rider.pose();
  }

  // ---------- assets built with Blender ----------

  const loader = new GLTFLoader(), asset = (name) => new URL(`./assets/${name}`, import.meta.url).href;
  const kept = [];                                             // what the assets own: geometry and textures

  // Textures and shader for a loaded model. `extra` holds the uniforms only this kind of model has.
  function modelMaterial(source, extra, defines) {
    const { map, normalMap, roughnessMap } = source;
    if (!map || !normalMap || !roughnessMap) throw new Error('the model has no textures');
    for (const t of [map, normalMap, roughnessMap]) { t.anisotropy = 4; kept.push(t); }
    const m = material(MODEL_VS, MODEL_FS, { tColour: { value: map }, tRelief: { value: normalMap }, tSurface: { value: roughnessMap }, uStarCol: starCol, uSun: sun, uTime: time, ...lentSky, ...extra }, { side: THREE.DoubleSide });
    m.defines = { AMBIENT: '1.', RIM: '.6', ...defines };
    source.dispose();
    return m;
  }

  // The same shader and textures again, with some values of its own.
  function twin(m, uniforms) {
    const t = material(m.vertexShader, m.fragmentShader, { ...m.uniforms, ...uniforms }, { side: m.side });
    t.defines = m.defines;
    return t;
  }

  // The parts of a model that shine, by the name of their material: how they behave (see ARMOUR_FS) and their colour.
  const SHINE = { Seam: [2, '#ff8a35'], Engine: [4, '#ffb070'], Ring_violet: [3, '#8f7bff'], Ring_cyan: [3, '#7fd8ff'], Ring_ice: [3, '#a9c8ff'], Lamp_yellow: [1, YELLOW], Lamp_cyan: [1, CYAN], Lamp_warm: [1, '#ffe3b4'],
    Lamp_window: [1, '#ffcf8c'], Lamp_ice: [1, '#a8e2ff'], Lamp_green: [1, '#5dffa6'], Lamp_red: [1, '#ff5a70'], Chequer_light: [1, '#9b98ad'], Chequer_dark: [1, '#0a0918'] };

  // Sort a ship's meshes by the node that carries them: its textured shape, and one mesh of everything that shines.
  function shipParts(model, names) {
    const parts = Object.fromEntries(names.map((name) => [name, { hull: null, lights: [] }]));
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (!o.isMesh) return;
      const shine = SHINE[o.material.name], home = names.includes(o.name) ? o.name : names.includes(o.parent?.name) ? o.parent.name : names[0];
      if (!shine) { parts[home].hull = o; kept.push(o.geometry); return; }
      const g = o.geometry.toNonIndexed(), n = g.attributes.position.count, at = new Float32Array(g.attributes.position.array), c = lin(shine[1]), colour = new Float32Array(n * 3), up = new Float32Array(n * 3);
      o.geometry.dispose(); g.dispose(); o.material.dispose();
      for (let i = 0; i < n; i++) { c.toArray(colour, i * 3); up[i * 3 + 2] = 1; }
      const plain = new THREE.BufferGeometry();
      for (const [key, array, size] of [['position', at, 3], ['normal', up, 3], ['color', colour, 3], ['aGlow', new Float32Array(n).fill(shine[0]), 1]]) plain.setAttribute(key, new THREE.BufferAttribute(array, size));
      parts[home].lights.push(plain);
    });
    for (const name of names) if (!parts[name].hull) throw new Error(`the model has no "${name}"`);
    return parts;
  }

  // On the low tier the drawn versions stay in use: they are lighter. Each swap is [drawn meshes, modelled groups].
  const swaps = [];
  function swap(drawn, modelled) {
    swaps.push([drawn.map((m) => [m, m.geometry]), modelled]);
    chooseModels();
  }
  function chooseModels() {
    const plain = tier === 'low';
    for (const [drawn, modelled] of swaps) {
      for (const [m, geometry] of drawn) m.geometry = plain ? geometry : nothing;
      for (const g of modelled) g.visible = !plain;
    }
    drawnRider.visible = plain || !rider;
  }

  // Put one node of a ship in place of drawn meshes; what moved those now moves this.
  function fitPart(part, mat, lightMat, parent, shift = parent.position) {
    if (shift.lengthSq()) mat = twin(mat, { uShift: { value: shift } });
    const group = new THREE.Group();
    parent.add(group);
    mesh(part.hull.geometry, mat, group);
    if (part.lights.length) { part.shine ??= part.lights.length > 1 ? merged(part.lights) : part.lights[0]; if (!kept.includes(part.shine)) kept.push(part.shine); mesh(part.shine, lightMat, group); }
    return group;
  }

  async function loadRider() {
    const { scene: model } = await loader.loadAsync(asset('rider.glb'));
    const find = (name) => { const o = model.getObjectByName(name); if (!o) throw new Error(`the rider has no "${name}"`); return o; };
    const names = ['rider', 'crank', 'wheel_rear', 'wheel_front'], [skin, turning, ...hoops] = names.map(find);
    model.updateMatrixWorld(true);
    if (dead) return;
    const bones = Array.from({ length: 8 }, () => new THREE.Matrix4()), still4 = Array.from({ length: 8 }, () => new THREE.Matrix4());
    const mat = modelMaterial(skin.material, { uBones: { value: bones }, uTrail: trailTint, uJersey: jersey, uGlowCol: flameCol }, { RIGGED: '', AMBIENT: '1.45', RIM: '.85' });
    // Bone 0 is the bicycle, 1 the torso, then thigh, shin and foot on each side. Their places when the skin was made:
    const made = [null, new THREE.Matrix4().makeTranslation(0, -RIG.hipY, -RIG.hipZ), ...['hip_r', 'knee_r', 'ankle_r', 'hip_l', 'knee_l', 'ankle_l'].map((name) => find(name).matrixWorld.clone().invert())];
    const levers = [null, torso, legsOf[0].thigh, legsOf[0].shin, legsOf[0].shoe, legsOf[1].thigh, legsOf[1].shin, legsOf[1].shoe];
    const flat = twin(mat, { uBones: { value: still4 } });       // the turning parts carry the same rig values, all of them bone 0
    const body = new THREE.Group(), angle = turning.userData.crank_angle ?? 0;
    const add = (o, m) => { const x = mesh(o.geometry, m, body); x.position.copy(o.position); kept.push(o.geometry); return x; };
    add(skin, mat);
    const pedals = add(turning, flat), spin = hoops.map((o) => add(o, flat));
    ship.add(body);
    swap([], [body]);
    rider = { pose() {
      for (let i = 1; i < 8; i++) { levers[i].updateMatrix(); bones[i].multiplyMatrices(levers[i].matrix, made[i]); }
      pedals.rotation.x = turnOf - angle;
      for (const w of spin) w.rotation.x = wheelTurn;
    } };
    rider.pose();
    chooseModels();
  }

  async function loadArrival() {
    const { scene: model } = await loader.loadAsync(asset('arrival-ship.glb')), parts = shipParts(model, ['body', 'drive']);
    if (dead) return;
    const mat = modelMaterial(parts.body.hull.material, { uShift: { value: new THREE.Vector3() }, uBay: bayGlow, uSoot: { value: 0 }, uHeat: { value: 0 } });
    const whole = fitPart(parts.body, mat, hullMat, arrival);
    const wheel = fitPart(parts.drive, mat, hullMat, driveRing);     // rides on the drawn ring, which turns
    wheel.position.set(0, 0, 0);
    swap(drawnArrival, [whole, wheel]);
  }

  async function loadHorizon() {
    const { scene: model } = await loader.loadAsync(asset('horizon-ship.glb')), parts = shipParts(model, ['body', 'ring', 'door_l', 'door_r']);
    if (dead) return;
    const first = modelMaterial(parts.body.hull.material, { uShift: { value: new THREE.Vector3() }, uBay: bayGlow, uSoot: spentShip.u.uSoot, uHeat: spentShip.u.uHeat });
    const second = twin(first, { uSoot: freshShip.u.uSoot, uHeat: freshShip.u.uHeat });
    [[spentShip, first], [freshShip, second]].forEach(([s, mat]) => {
      const made = [fitPart(parts.body, mat, s.mat, s.group), fitPart(parts.ring, mat, s.mat, s.ring)];
      // The doors close the mouth, so they take the light, soot and heat of the prow and none of the hangar's shade.
      s.doors.forEach((d, i) => { made.push(fitPart(parts[i ? 'door_r' : 'door_l'], mat, s.mat, d, d.position.clone().setZ(3))); });
      swap(s.drawn, made);
    });
  }
  const nothing = own(new THREE.BufferGeometry());
  nothing.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  const trailTint = { value: Array.from({ length: 5 }, () => lin(YELLOW)) }, jersey = { value: 0 };

  // One failed file only costs its own model.
  const models = Promise.all([loadRider, loadArrival, loadHorizon].map((load) => load().then(() => { if (sceneReady) refresh(); }, (error) => { if (!dead) console.info(`Drawn version kept: ${error.message}`); })));
  let sceneReady = false;

  // The panoramas: this system's, and the next one's so that it is there when the ship comes out of the gateway.
  const skies = new Map(), bitmaps = new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  function fetchSky(index) {
    if (!PANORAMAS.has(index) || skies.has(index) || tier === 'low') return;
    const entry = { map: null };
    skies.set(index, entry);
    bitmaps.loadAsync(asset(`sky-${index}.jpg`)).then((picture) => {
      if (dead || skies.get(index) !== entry) { picture.close?.(); return; }
      const t = entry.map = new THREE.Texture(picture);
      t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.wrapS = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
      if (state.systemIndex === index && builtKey) { showSky(index); if (!looping()) skyU.uMix.value = 1; refresh(); }
    }, (error) => { if (!dead) console.info(`Painted sky kept: ${error.message || 'it did not load'}`); });
  }
  function dropSky(index) {
    const t = skies.get(index)?.map;
    skies.delete(index);
    if (t) { t.dispose(); t.image?.close?.(); }
  }
  // Use a system's panorama if it is here. Returns whether it is.
  function showSky(index) {
    const t = skies.get(index)?.map ?? null;
    skyU.uPanorama.value = t ?? blank;
    lentSky.uSky.value = holeU.uSky.value = t ?? nebulaMap.texture;
    lentSky.uSkyOn.value = t ? 1 : 0;
    return !!t;
  }

  pedal();

  const flare = mesh(billboard, material(BILL_VS, GLINT_FS, { uCol: flameCol, uPower: { value: 0.3 }, uSize: { value: 1 } }, ADD), ship, 6);
  flare.position.set(0, 0.10, RIG.rear - 0.12);
  const exhaustGeo = own(new THREE.BufferGeometry()), EXHAUST = 120;    // specks of light thrown up by the rear wheel
  {
    const rnd = seeded(21), seeds = new Float32Array(EXHAUST * 4).map(() => rnd());
    exhaustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(EXHAUST * 3), 3));
    exhaustGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  }
  const exhaust = new THREE.Points(exhaustGeo, material(EXHAUST_VS, EXHAUST_FS, { uTime: time, uPower: engine, uPx: px, uCol: flameCol }, ADD));
  exhaust.frustumCulled = false;
  exhaust.renderOrder = 5;
  exhaust.userData.count = EXHAUST;
  ship.add(exhaust);

  const trailGeo = own(strip(TRAIL_N, 'aTan'));
  const trailU = { uCols: { value: Array.from({ length: 5 }, () => lin(YELLOW)) }, uCount: { value: 1 }, uTime: time, uPower: { value: 1 }, uW: { value: 0.5 }, uMinPx: { value: 3 }, uH: viewH, uEndOn: { value: 0.12 } };
  const trail = mesh(trailGeo, material(RIBBON_VS, TRAIL_FS, trailU, ADD), scene, 4);

  // ---------- effects ----------

  const beamGeo = own(strip(24, 'aTan'));
  const beamU = { uCol: { value: lin(YELLOW) }, uAge: { value: 0 }, uW: { value: 0.42 }, uMinPx: { value: 6 }, uH: viewH, uEndOn: { value: 0.05 } };
  const beam = mesh(beamGeo, material(RIBBON_VS, BEAM_FS, beamU, { ...ADD, side: THREE.DoubleSide }), scene, 7);

  const SPARKS = 1150, TAILS = 5, burstGeo = own(new THREE.BufferGeometry());
  {
    const rnd = seeded(31), n = SPARKS * TAILS, dir = new Float32Array(n * 3), seed = new Float32Array(n * 4), lag = new Float32Array(n);
    for (let i = 0; i < SPARKS; i++) {
      const z = rnd() * 2 - 1, a = rnd() * TAU, s = Math.sqrt(1 - z * z), d = [Math.cos(a) * s, z, Math.sin(a) * s], e = [rnd(), rnd(), rnd(), rnd()];
      for (let k = 0; k < TAILS; k++) { const j = i * TAILS + k; dir.set(d, j * 3); seed.set(e, j * 4); lag[j] = k; }
    }
    burstGeo.setAttribute('position', new THREE.BufferAttribute(dir, 3));
    burstGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    burstGeo.setAttribute('aLag', new THREE.BufferAttribute(lag, 1));
  }
  const burstU = { uAge: { value: 9 }, uScale: { value: 1 }, uPx: px, uCols: { value: JERSEYS.map(lin) } };
  const sparks = new THREE.Points(burstGeo, material(BURST_VS, BURST_FS, burstU, ADD));
  sparks.frustumCulled = false;
  sparks.renderOrder = 8;
  sparks.userData.count = SPARKS * TAILS;
  scene.add(sparks);

  const shockProg = { value: 1 }, shockA = { value: lin(YELLOW) }, shockB = { value: lin(INK) };
  const shocks = [0, 1].map((flat) => mesh(billboard, material(SHOCK_VS, SHOCK_FS, { uSize: { value: 1 }, uFlat: { value: flat }, uProg: shockProg, uColA: shockA, uColB: shockB },
    { ...ADD, side: THREE.DoubleSide }), scene, 7));

  const CROWD = 460, crowdGeo = own(new THREE.BufferGeometry()), crowdPower = { value: 0 };
  {
    const rnd = seeded(51);
    crowdGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CROWD * 3), 3));
    crowdGeo.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(CROWD * 4).map(() => rnd()), 4));
  }
  const crowd = new THREE.Points(crowdGeo, material(CROWD_VS, BURST_FS, { uTime: time, uPower: crowdPower, uPx: px }, ADD));
  crowd.frustumCulled = false;
  crowd.renderOrder = 5;
  scene.add(crowd);

  const STREAKS = 900, streakGeo = own(new THREE.BufferGeometry());
  {
    const rnd = seeded(41), n = STREAKS * 4, seed = new Float32Array(n * 4), corner = new Float32Array(n * 2), index = [];
    for (let i = 0; i < STREAKS; i++) {
      const e = [rnd(), rnd(), rnd(), rnd()];
      for (let k = 0; k < 4; k++) { seed.set(e, (i * 4 + k) * 4); corner.set([k >> 1, k % 2 ? 1 : -1], (i * 4 + k) * 2); }
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2);
    }
    streakGeo.setIndex(index);
    streakGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    streakGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    streakGeo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
  }
  const travel = { value: 0 }, nebA = { value: lin(VIOLET) }, nebB = { value: lin(CYAN) };
  const streakU = { uTravel: travel, uStretch: { value: 0 }, uPower: { value: 0 }, uCol: starCol };
  const streaks = mesh(streakGeo, material(STREAK_VS, STREAK_FS, streakU, { ...ADD, side: THREE.DoubleSide }), camera, 9);
  const tunnelU = { uTravel: travel, uPower: { value: 0 }, uTime: time, uA: nebA, uB: nebB };
  const tunnel = mesh(own(new THREE.CylinderGeometry(7, 7, 200, 48, 1, true).rotateX(Math.PI / 2).translate(0, 0, -98)),
    material(TUNNEL_VS, TUNNEL_FS, tunnelU, { ...ADD, side: THREE.BackSide }), camera, -5);

  // The light at the end of the tunnel.
  const mouth = mesh(billboard, material(BILL_VS, GLINT_FS, { uCol: nebB, uPower: { value: 0 }, uSize: { value: 62 } }, ADD), camera, -4);
  mouth.position.z = -190;

  // ---------- scene state ----------

  let W = 0, H = 0, state = normalise(null), builtKey = '';
  let mode = 'bridge', running = false, visible = true, lost = false, dead = false, raf = 0, lastFrame = 0;
  let shipPos = 0, shipScale = BRIDGE_RIDER, engineLevel = 0.4, bright = 1, focusAt = null;
  let shot = null, queued = null, burstAge = 9, shockAge = 9, shockLife = 1.6, beamAge = 9, pulseAge = 9;
  const inset = { top: 0, right: 0, bottom: 0, left: 0 }, insetTo = { ...inset }, insetFrom = { ...inset };
  let insetK = 1, fitDirty = true;
  const orbit = { yaw: 0, pitch: 0, zoom: 1, toYaw: 0, toPitch: 0, toZoom: 1, pan: new THREE.Vector3(), toPan: new THREE.Vector3(), spinYaw: 0, spinPitch: 0 };
  // What a shot asks of the frame; cleared before every update.
  const fx = { streak: 0, stretch: 0, speed: 0, tunnel: 0, flash: 0, blur: 0, bloom: 0, engine: 0, fov: 0, fade: 1, kick: 0, hide: false, free: 0, crowd: 0, soft: 0, body: 1, bay: 1, jets: 0, stowed: false, red: 0, shut: 0, spread: 0, heat: 0, dockShut: 0, dockCharge: 0, dockHeat: 0 };
  const flashCol = grade.uniforms.uFlashCol.value;

  const looping = () => running && visible && !lost && !dead && !document.hidden && !reduceQuery.matches && W > 0;
  const cue = (name) => { try { onCue?.(name); } catch (error) { console.error(error); } };

  // ---------- quality ----------

  let wanted = 'auto', tier = 'high', ratio = 0, slow = { time: 0, worst: 0, frames: 0 }, fps = 0;

  function applyTier() {
    const t = TIERS[tier], cap = mode === 'dim' ? 1 : mode === 'focus' ? 1.5 : 2;   // long sessions run cooler
    ratio = Math.min(window.devicePixelRatio || 1, t.dpr, shot ? 2 : cap);
    if (W < 1 || H < 1) return;
    renderer.setPixelRatio(ratio);
    renderer.setSize(W, H, false);
    // The scene is always drawn into renderTarget2 (two later passes swap), so only that one needs MSAA.
    const samples = ratio > 1.5 ? Math.min(2, t.samples) : t.samples;
    if (composer.renderTarget2.samples !== samples) { composer.renderTarget2.samples = samples; composer.renderTarget2.dispose(); }
    composer.renderTarget1.samples = 0;
    composer._pixelRatio = ratio;
    composer.setSize(W, H);
    chooseModels();
    bloom.enabled = t.bloom > 0;
    if (t.bloom) bloom.setSize(W * ratio * t.bloom, H * ratio * t.bloom);
    for (const p of [...layers, exhaust, sparks]) p.geometry.setDrawRange(0, Math.ceil(p.userData.count * (p === layers[0] ? Math.max(0.5, t.points) : t.points)));
    streakGeo.setDrawRange(0, Math.ceil(STREAKS * Math.max(0.35, t.points)) * 6);
    for (const p of [...layers, traffic]) p.material.uniforms.uPx.value = ratio;
    viewH.value = H * ratio;
    slow = { time: 0, worst: 0, frames: 0 };
  }

  // 'auto' steps down when frames stay slow for two seconds (one stray hitch is forgiven) and never back up.
  function watchSpeed(dt) {
    fps = fps ? lerp(fps, 1 / Math.max(dt, 0.001), 0.08) : 1 / Math.max(dt, 0.001);
    if (wanted !== 'auto' || shot || mode === 'dim' || tier === 'low') return;
    slow.time += dt; slow.frames++; slow.worst = Math.max(slow.worst, dt);
    if (slow.time - slow.worst < 2 || slow.frames < 4) return;
    const mean = ((slow.time - slow.worst) / (slow.frames - 1)) * 1000;
    slow = { time: 0, worst: 0, frames: 0 };
    if (mean > (mode === 'focus' ? 45 : 24)) { tier = TIER_ORDER[TIER_ORDER.indexOf(tier) + 1]; applyTier(); }
  }

  function setQuality(q) {
    wanted = q in TIERS ? q : 'auto';
    if (wanted !== 'auto') tier = wanted;
    applyTier();
    if (builtKey) fetchSky(state.systemIndex);                  // skipped until now if the tier was low
    refresh();
  }

  // ---------- building a system ----------

  function buildRoute(n, rnd) {
    // Planets zigzag in depth and height. The road swings round the outside of each one, and the stop
    // is the outermost point of that swing.
    const flip = rnd() < 0.5 ? 1 : -1, gap = n > 6 ? 11 : 12.4;
    const out = new THREE.Vector3(0.80, 0, -0.60), knots = [new THREE.Vector3(0, -1.5, 9).addScaledVector(out, -16), new THREE.Vector3(0, -1.5, 9), new THREE.Vector3(0, -1.5, 9).addScaledVector(out, 6)], stops = [0, 1];
    for (let i = 0; i < n; i++) {
      const p = planets[i], side = (i % 2 ? -1 : 1) * flip, last = i === n - 1;
      p.r = (theme.value === 1 ? lerp(3.0, 5.0, rnd()) : lerp(3.0, 4.2, rnd())) * (last ? 1.08 : 1) * (n > 6 ? 0.86 : 1);
      p.at.set(21 + gap * i + (rnd() - 0.5) * 2, side * -lerp(0.6, 3.6, rnd()) + (rnd() - 0.5) * 3, side * lerp(5, 9.5, rnd())).multiplyScalar(SPREAD);
      const wide = p.r * 1.5 + 2.1, drop = p.r * 0.55, tilt = p.r * 0.28;
      knots.push(new THREE.Vector3(p.at.x - wide * 0.92, p.at.y - drop + tilt, p.at.z + side * wide * 0.25));
      p.stop.set(p.at.x + wide * 0.1, p.at.y - drop, p.at.z + side * wide);
      stops.push(knots.length);
      knots.push(p.stop.clone());
      knots.push(new THREE.Vector3(p.at.x + wide * 0.95, p.at.y - drop + tilt, p.at.z + side * wide * 0.15));
    }
    // From the last planet the road runs up into the open bay of the ship that waits there. Beyond it: the gateway.
    const end = planets[n - 1], wide = end.r * 1.5 + 2.1, side = Math.sign(end.at.z), away = new THREE.Vector3(0.72, 0.10, -0.69).normalize(), dockAt = new THREE.Vector3(end.at.x + wide + 7.5, end.at.y + 1.5, end.at.z - (side > 0 ? 5 : 7));
    knots.push(dockAt.clone().addScaledVector(away, -3.2), dockAt.clone());
    hole.position.copy(dockAt).add(v1.set(92, 30, -205));     // far enough back for the ship to stand clear in front of it
    stops.push(knots.length - 1);
    const curve = new THREE.CatmullRomCurve3(knots, false, 'centripetal'), fine = 420, spots = Array.from({ length: fine + 1 }, () => new THREE.Vector3()), far = new Float32Array(fine + 1);
    let total = 0;
    for (let leg = 0; leg <= n + 1; leg++) {                   // leg 0 is the run-up to the gate
      for (let k = 0; k <= fine; k++) {
        curve.getPoint(Math.min(1, lerp(stops[leg], stops[leg + 1], k / fine) / (knots.length - 1)), spots[k]);
        far[k] = k ? far[k - 1] + spots[k].distanceTo(spots[k - 1]) : 0;
      }
      for (let k = 0, j = 0; k <= SEG; k++) {
        const goal = (k / SEG) * far[fine], at = leg * SEG + k;
        while (j < fine - 1 && far[j + 1] < goal) j++;
        route.p[at].lerpVectors(spots[j], spots[j + 1], clamp((goal - far[j]) / (far[j + 1] - far[j] || 1), 0, 1));
        route.len[at] = total + goal;
      }
      total += far[fine];
    }
    const count = (n + 2) * SEG + 1;
    for (let i = 0; i < count; i++) route.t[i].subVectors(route.p[Math.min(count - 1, i + 1)], route.p[Math.max(0, i - 1)]).normalize();
    for (let i = 0; i < count; i++) {                          // bank into the bends
      v1.subVectors(route.t[Math.min(count - 1, i + 5)], route.t[Math.max(0, i - 5)]).multiplyScalar(1.1).clampLength(0, 0.42);
      route.u[i].copy(UP).add(v1).addScaledVector(route.t[i], -v2.copy(UP).add(v1).dot(route.t[i])).normalize();
    }
    route.n = n;
    for (let i = 0; i < ROUTE; i++) {
      const at = Math.min(i, count - 1), pos = i < count ? at / SEG - 1 : n + 2;
      setCross(roadGeo, 'aAcross', i, route.p[at], v1.crossVectors(route.u[at], route.t[at]).normalize(), pos, route.len[at]);
      setCross(glowGeo, 'aTan', i, route.p[at], route.t[at], pos, route.len[at]);
      railGeos.forEach((g, k) => setCross(g, 'aAcross', i, v2.copy(route.p[at]).addScaledVector(v1, (k ? 1 : -1) * ROAD_W * 1.07).addScaledVector(route.u[at], 0.26), route.u[at], pos, route.len[at]));
    }
    railGeos.forEach((g) => { touch(g, 'aAcross'); g.setDrawRange(0, (count - 1) * 6); });

    // Lamps on the rails, then a pair of markers at every fifth of each leg.
    const stand = (m, i, pos, off, up, pips) => {
      routeAt(pos, v1, v2, v3);
      const across = c1.crossVectors(v3, v2).normalize();
      m4.makeBasis(across, v3, v2).scale(c3.setScalar(m === markers ? 0.74 : 1)).setPosition(v1.addScaledVector(across, off).addScaledVector(v3, up));
      m.setMatrixAt(i, m4);
      m.geometry.attributes.aAt.setX(i, pos);
      m.geometry.attributes.aPips.setX(i, pips);
    };
    let k1 = 0, k2 = 0;
    for (let leg = 0; leg < n; leg++) {
      for (let j = 0; j < POSTS; j++) for (const s of [-1, 1]) stand(posts, k1++, leg + (j + 0.7) / (POSTS + 0.4), s * ROAD_W * 1.07, 0, 0);
      for (let j = 1; j < 5; j++) for (const s of [-1, 1]) stand(markers, k2++, leg + j / 5, s * (ROAD_W + 1.15), -0.1, j);
    }
    for (const [m, k] of [[posts, k1], [markers, k2]]) { m.count = k; m.instanceMatrix.needsUpdate = m.geometry.attributes.aAt.needsUpdate = m.geometry.attributes.aPips.needsUpdate = true; }
    for (let i = 0; i < n; i++) {
      routeAt(i + 0.994, v1, v2, v3);
      m4.makeBasis(c1.crossVectors(v3, v2).normalize(), v3, v2);
      planets[i].arch.quaternion.setFromRotationMatrix(m4);
      planets[i].arch.position.copy(v1);
    }
    touch(roadGeo, 'aAcross');
    touch(glowGeo, 'aTan');
    roadGeo.setDrawRange(0, (count - 1) * 24);
    glowGeo.setDrawRange(0, (count - 1) * 6);
  }

  // Which surface a stage type gets in each kind of system: sprint, hilly, mountain, not yet known.
  const SURFACES = [[0, 1, 2, 3], [0, 4, 5, 0], [6, 1, 2, 6], [6, 1, 2, 3]], RELIEF = [0, 0.05, 0.13, 0.05, 0, 0, 0.02], CLOUDS = [[0, 0.86, 0.6, 0], [0, 0, 0, 0], [0, 0.45, 0.35, 0], [0, 0, 0.16, 0]];
  function bakePlanet(p, stageType) {
    const type = SURFACES[theme.value][stageType];
    const key = `${p.off.x.toFixed(4)}|${type}`;
    if (p.baked === key) return;
    p.baked = key;
    surfaceBake.uniforms.uOff.value.copy(p.off);
    surfaceBake.uniforms.uType.value = type;
    surfaceBake.uniforms.uBands.value = p.bands;
    bake(surfaceBake, p.map);
    p.u.uRelief.value = RELIEF[type];
  }

  const keyOf = (s) => `${s.systemIndex}|${s.stages.length}|${s.lap}`;

  function build() {
    const { systemIndex, stages } = state, n = stages.length, rnd = seeded(systemIndex + 1), look = lookOf(systemIndex);
    builtKey = keyOf(state);
    dock.userData.armoured = systemIndex > 0 || state.lap > 0;
    arrival.visible = !dock.userData.armoured;
    spentShip.group.visible = dock.userData.armoured;
    theme.value = look.theme;
    starCol.value.copy(look.star);
    nebA.value.copy(look.a);
    nebB.value.copy(look.b);
    if (!sharedBaked) bakeShared();
    buildRoute(n, rnd);

    // The brightest band of nebula always crosses the view behind the system, at a seeded slant.
    const slant = lerp(0.25, 0.7, rnd()) * (rnd() < 0.5 ? -1 : 1), u = nebulaBake.uniforms;
    u.uA.value = look.a; u.uB.value = look.b;
    u.uAxis.value.set(Math.sin(slant), Math.cos(slant), 0.42).normalize();
    u.uOff.value.set(rnd() * 40, rnd() * 40, rnd() * 40);
    u.uDensity.value = look.density;
    u.uScale.value = look.scale;
    for (const index of [...skies.keys()]) if (index !== systemIndex && index !== (systemIndex + 1) % 4) dropSky(index);
    fetchSky(systemIndex);
    fetchSky((systemIndex + 1) % 4);
    if (showSky(systemIndex)) skyU.uMix.value = 1; else {
      skyU.uMix.value = 0;
      const size = TIERS[tier].sky;
      if (nebulaMap.width !== size) nebulaMap.setSize(size, size / 2);
      bake(nebulaBake, nebulaMap);
    }
    wispBake.uniforms.uA.value = look.a; wispBake.uniforms.uB.value = look.b;
    if (wispMap.width !== 2048) wispMap.setSize(2048, 1024);
    bake(wispBake, wispMap);
    bodyKind = look.sun; bodyRoll = look.roll; bodySize = look.size;
    bakeHole();
    for (const kind in bodies) { bodies[kind].visible = kind === bodyKind; bodies[kind].scale.setScalar(2000 * (Math.tan(BODIES[kind].half * DEG) / SUN_AWAY) * bodySize); }
    for (let i = 0; i < galaxies.count; i++) {
      const z = rnd() * 2 - 1, turn = rnd() * TAU, flat = Math.sqrt(1 - z * z), size = lerp(26, 150, rnd() ** 3.5);
      v1.set(Math.cos(turn) * flat, z, Math.sin(turn) * flat).multiplyScalar(1500);
      m4.compose(v1, q1.setFromRotationMatrix(m4.lookAt(v1, v2.set(0, 0, 0), UP)).multiply(q2.setFromEuler(euler.set(rnd() * 1.25, rnd() * 1.1, rnd() * 6))), v3.set(size, size, 1));
      galaxies.setMatrixAt(i, m4);
      galaxies.geometry.attributes.aSeed.setXYZW(i, rnd(), rnd(), rnd(), rnd());
    }
    galaxies.instanceMatrix.needsUpdate = galaxies.geometry.attributes.aSeed.needsUpdate = true;

    const mapSize = TIERS[tier].map;
    planets.forEach((p, i) => {
      p.group.visible = p.arch.visible = i < n;
      if (i >= n) return;
      if (p.map.width < mapSize) { p.map.setSize(mapSize, mapSize / 2); p.baked = ''; }
      p.last = i === n - 1;
      p.off.set(rnd() * 30, rnd() * 30, rnd() * 30);
      p.bands = lerp(7, 12, rnd());
      p.spin = lerp(0.03, 0.075, rnd());
      p.body.scale.setScalar(p.r);
      p.halo.scale.setScalar(p.r);
      p.deck.scale.setScalar(p.r * 1.022);
      p.body.rotation.set(lerp(-0.4, 0.4, rnd()), 0, lerp(-0.35, 0.35, rnd()));
      p.hu.uSize.value = p.r * 2.6;
      p.hu.uRad.value = p.r;
      p.u.uAccent.value.copy(rnd() < 0.5 ? look.a : look.b);
      p.ring.rotation.set(-Math.PI / 2 + lerp(0.30, 0.52, rnd()), lerp(0.12, 0.42, rnd()) * (rnd() < 0.5 ? -1 : 1), 0);
      p.ring.material.depthWrite = p.last;
      p.ring.geometry = p.last ? finishGeo : ringGeo;
      p.ring.scale.setScalar(p.r * (p.last ? 1.62 : 1.35));
      p.ru.uOut.value = p.last ? 1.27 : 1.62;
      p.ru.uRad.value = p.r;
      p.group.updateMatrixWorld();
      v1.set(0, 0, 1).applyQuaternion(p.ring.quaternion);
      p.u.uRing.value.set(v1.x, v1.y, v1.z, 0);
      p.u.uRingR.value.set(p.ring.scale.x, p.ring.scale.x * p.ru.uOut.value);
      p.ru.uCells.value = 72;
    });

    routeAt(0, v1, v2, v3);
    m4.makeBasis(new THREE.Vector3().crossVectors(v3, v2).normalize(), v3, v2);
    gate.quaternion.setFromRotationMatrix(m4);
    dock.userData.rest.copy(m4).setPosition(v1);
    routeAt(n + 1, c1, c2, c3);                                // the waiting ship faces back down the road
    c2.negate();
    carrier.userData.rest.makeBasis(new THREE.Vector3().crossVectors(c3, c2).normalize(), c3, c2).setPosition(c1.addScaledVector(c2, 1.4));
    for (const craft of [dock, carrier]) craft.userData.inverse.copy(craft.userData.rest).invert();
    parkShips();
    gate.position.copy(v1).addScaledVector(v2, 2.2).addScaledVector(v3, 0.35);
    fitDirty = true;
    if (focusAt !== null && focusAt >= n) focusAt = null;
  }

  // Put both ships where they belong. `late` holds the arriving one back along its line of approach.
  function parkShips(late = 0) {
    for (const craft of [dock, carrier]) craft.userData.rest.decompose(craft.position, craft.quaternion, craft.scale);
    if (late) dock.position.addScaledVector(v1.set(0, 0, 1).applyQuaternion(dock.quaternion), -late).addScaledVector(UP, late * 0.10);
    dock.updateMatrixWorld();
    carrier.updateMatrixWorld();
  }

  // Position, direction and up at a place on the route, in stage units (0 = start gate).
  function routeAt(pos, p, t, u) {
    const f = clamp((pos + 1) * SEG, 0, (route.n + 2) * SEG - 0.001), i = Math.floor(f), k = f - i;
    p.lerpVectors(route.p[i], route.p[i + 1], k);
    t.lerpVectors(route.t[i], route.t[i + 1], k).normalize();
    u.lerpVectors(route.u[i], route.u[i + 1], k).normalize();
  }

  // Bring colours and planet surfaces into line with `state`. With `snap`, nothing fades in.
  function reflect(snap) {
    if (builtKey !== keyOf(state)) { build(); snap = true; shipPos = state.position; }
    const colours = TRAILS.get(state.trail);
    state.stages.forEach((st, i) => {
      const p = planets[i];
      bakePlanet(p, st.type);
      p.u.uType.value = st.type;
      if (st.done) p.lane.value.set(LANES.get(st.lane));
      else if (p.last) p.lane.value.set('#6a62b8');
      p.arch.geometry = archGeos[st.type];
      p.u.uCloud.value = CLOUDS[theme.value][st.type];
      p.deck.visible = theme.value !== 1 && (st.type === 1 || st.type === 2);
      p.want = st.done ? 1 : 0;
      if (snap) p.reveal.value = p.want;
      p.ring.visible = p.last || (st.done && st.type === 0);
      p.ru.uMode.value = p.last ? 0 : 1;
      p.u.uRing.value.w = p.ring.visible ? 1 : 0;
    });
    trailU.uCount.value = colours.length;
    for (let i = 0; i < 5; i++) trailU.uCols.value[i].set(colours[i % colours.length]);
    flameCol.value.set(colours[0]);
    for (let i = 0; i < 5; i++) trailTint.value[i].set(colours[i % colours.length]);
    jersey.value = colours.length === 2 ? 1 : colours.length > 2 ? 2 : 0;
    if (snap) shipPos = state.position;
  }

  // ---------- camera ----------

  const pose = () => ({ p: new THREE.Vector3(), q: new THREE.Quaternion(), f: FOV });
  const now = pose(), from = pose(), a = pose(), b = pose();   // current view; blend start; scratch
  let blend = 1, blendTime = 1.6, crossing = false;          // crossing: between the wide shot and the chase
  const fit = { yaw: 0, pitch: 0, dist: 80, at: new THREE.Vector3() };
  const shipAt = new THREE.Vector3(), shipDir = new THREE.Vector3(0, 0, 1), shipUp = new THREE.Vector3(0, 1, 0), nextAt = new THREE.Vector3();
  const c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), c3 = new THREE.Vector3();

  function copyPose(out, src) { out.p.copy(src.p); out.q.copy(src.q); out.f = src.f; return out; }
  function mixPose(out, x, y, k) { out.p.lerpVectors(x.p, y.p, k); out.q.slerpQuaternions(x.q, y.q, k); out.f = lerp(x.f, y.f, k); return out; }
  // Fly from pose x to pose y by circling `gaze`, keeping it in the middle of the frame on the way.
  function gazeMix(out, x, y, k, gaze, lift = 0) {
    if (k < 1 && inBay(x.p) !== inBay(y.p)) {                  // no way through the hull: cut, with a short dip to black
      copyPose(out, k < 0.5 ? x : y);
      fx.fade = Math.min(fx.fade, smooth(0, 0.3, Math.abs(k - 0.5)));
      return out;
    }
    const ax = x.p.x - gaze.x, az = x.p.z - gaze.z, bx = y.p.x - gaze.x, bz = y.p.z - gaze.z;
    const from1 = Math.atan2(ax, az), gap = Math.atan2(bx, bz) - from1, turn = Math.atan2(Math.sin(gap), Math.cos(gap));
    const ra = Math.max(0.5, Math.hypot(ax, az)), rb = Math.max(0.5, Math.hypot(bx, bz)), angle = from1 + turn * k, r = ra * (rb / ra) ** k;
    out.p.set(gaze.x + Math.sin(angle) * r, lerp(x.p.y, y.p.y, 1 - (1 - k) ** 1.7) + Math.sin(k * Math.PI) * lift, gaze.z + Math.cos(angle) * r);
    if (k < 1) keepClear(out.p);
    q2.setFromRotationMatrix(m4.lookAt(out.p, gaze, UP));
    out.q.slerpQuaternions(x.q, q2, smooth(0, 0.45, k)).slerp(y.q, smooth(0.72, 1, k));
    out.f = lerp(x.f, y.f, k);
    return out;
  }
  function look(out, at, f) { out.q.setFromRotationMatrix(m4.lookAt(out.p, at, UP)); out.f = f; return out; }
  function startBlend(seconds, across = false) { copyPose(from, now); blend = 0; blendTime = seconds; crossing = across; }

  const back = (yaw, pitch, out) => out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));

  let sunPlaced = false;
  // Find the camera distance and aim that put the whole system inside the safe rectangle.
  function refit() {
    fitDirty = false;
    const sw = Math.max(60, W - inset.left - inset.right), sh = Math.max(60, H - inset.top - inset.bottom);
    const tall = smooth(1.15, 0.55, sw / sh), squat = smooth(2.2, 4, sw / sh), n = route.n;
    fit.yaw = lerp(-8 * DEG, -66 * DEG, tall);
    fit.pitch = lerp(lerp(23, 9, squat) * DEG, 40 * DEG, tall);
    const tanV = Math.tan((FOV * DEG) / 2), roomX = tanV * (sw / H) * 0.93, roomY = tanV * (sh / H) * 0.90;
    const bk = back(fit.yaw, fit.pitch, c1), right = c2.set(Math.cos(fit.yaw), 0, -Math.sin(fit.yaw)), up = c3.crossVectors(bk, right);
    fit.at.set(110, 10, -10);
    fit.dist = 330;
    for (let pass = 0; pass < 16; pass++) {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      const add = (p, r) => {
        v1.subVectors(p, fit.at);
        const d = Math.max(4, fit.dist - v1.dot(bk)), x = v1.dot(right), y = v1.dot(up);
        x0 = Math.min(x0, (x - r) / d); x1 = Math.max(x1, (x + r) / d); y0 = Math.min(y0, (y - r) / d); y1 = Math.max(y1, (y + r) / d);
      };
      for (const craft of [dock, carrier]) for (const z of [-22, -12, -1]) add(v2.set(0, 2.2, z).applyMatrix4(craft.userData.rest), z === -22 ? 7 : 4.5);
      add(hole.position, HOLE_SIZE * lerp(0.38, 0.10, squat));                    // the outer wisps of its disc may run on out of frame
      for (let i = 0; i < n; i++) add(planets[i].at, planets[i].r * (i === n - 1 ? 2.05 : 1.4));
      for (let i = SEG; i <= (n + 1) * SEG; i += 8) add(route.p[i], 2);
      fit.at.addScaledVector(right, ((x0 + x1) / 2) * fit.dist).addScaledVector(up, ((y0 + y1) / 2) * fit.dist);
      fit.dist *= Math.max((x1 - x0) / (2 * roomX), (y1 - y0) / (2 * roomY));
    }
    fit.high = clamp(PITCH_HIGH - fit.pitch, 0, 2); fit.low = PITCH_LOW - fit.pitch;

    // Hang the great body behind the system as seen from here, and light everything from its side.
    const place = BODIES[bodyKind], lx = lerp(place.right, -40, tall) * DEG, ly = lerp(place.up, 8, tall) * DEG;
    v3.copy(bk).negate().addScaledVector(right, Math.tan(lx)).addScaledVector(up, Math.tan(ly)).normalize();
    if (mode === 'bridge' || !sunPlaced) {                     // it must not slide about when a session changes the panels
      sunPlaced = true;
      bodyDir.copy(bk).negate().addScaledVector(right, lerp(lerp(place.at[0], -0.8, squat), -0.98, tall) * roomX).addScaledVector(up, lerp(place.at[1], -0.5, tall) * roomY).normalize();
    }
    sun.value.copy(v3).multiplyScalar(0.55).addScaledVector(right, 0.80 * Math.sign(place.right)).addScaledVector(UP, 0.42).addScaledVector(bk, 0.38).normalize().multiplyScalar(5000);
    const body = bodies[bodyKind];
    body.position.copy(bodyDir).multiplyScalar(1000);
    body.quaternion.setFromRotationMatrix(m4.lookAt(v2.set(0, 0, 0), body.position, UP)).multiply(q1.setFromAxisAngle(v2.set(0, 0, 1), bodyRoll));
    // Tip the gateway's disc so that this view looks a little way down on it.
    holeUp.copy(up).multiplyScalar(Math.cos(15 * DEG)).addScaledVector(bk, Math.sin(15 * DEG)).applyAxisAngle(bk, 17 * DEG).normalize();
  }

  // The establishing shot, or a closer look at one planet, plus a slow drift and wherever the user has steered.
  function bridgePose(out, zoom = 1) {
    if (fitDirty) refit();
    const t = time.value, calm = focusAt === null && orbit.zoom > 0.6 ? 1 : 0.4, yaw = fit.yaw + orbit.yaw + Math.sin(t * 0.075) * 0.045 * calm, pitch = clamp(fit.pitch + orbit.pitch + Math.sin(t * 0.052 + 1) * 0.018 * calm, PITCH_LOW, PITCH_HIGH);
    if (focusAt === null) {
      c3.copy(fit.at).add(orbit.pan);
      back(yaw, pitch, c1);
      out.p.copy(c3).addScaledVector(c1, fit.dist * zoom * orbit.zoom);
    } else {
      const p = planets[focusAt], narrow = clamp((H - inset.top - inset.bottom) / H, 0.25, 1) * clamp((W - inset.left - inset.right) / H, 0.3, 1);
      c3.copy(p.at).add(orbit.pan);
      back(yaw + 0.55, pitch * 0.72, c1);                      // round towards the sunlit side
      out.p.copy(c3).addScaledVector(c1, Math.max(p.r * 1.75, ((p.r * (p.last ? 6.6 : 5.8)) / narrow) * orbit.zoom));
    }
    keepClear(out.p);
    return look(out, c3, FOV);
  }

  // How far the camera stands from what it is looking at, before zooming.
  function reach() {
    if (focusAt === null) return fit.dist;
    const p = planets[focusAt];
    return (p.r * (p.last ? 6.6 : 5.8)) / (clamp((H - inset.top - inset.bottom) / H, 0.25, 1) * clamp((W - inset.left - inset.right) / H, 0.3, 1));
  }

  // Behind, above and a touch to one side of the ship, looking down the road to the next planet.
  // Composed for the safe rectangle: ship in its lower third, the planet it is riding to above.
  function chasePose(out, still = 0) {
    const t = time.value, calm = 1 - still * 0.75, sw = Math.max(60, W - inset.left - inset.right), sh = Math.max(60, H - inset.top - inset.bottom);
    const squeeze = clamp(H / sh, 1, 2.4), tanV = Math.tan((CHASE_FOV * DEG) / 2) * squeeze ** 0.45, roomY = (tanV * sh) / H, roomX = (tanV * sw) / H;
    c1.crossVectors(shipDir, UP).normalize();
    c2.subVectors(nextAt, shipAt);
    const side = c2.dot(c1) > 0 ? -1 : 1, goal = shipPos < route.n - 1e-3 ? planets[Math.max(0, Math.floor(shipPos + 1e-4))] : null;
    // Stand far enough back for the planet to fit as well, within reason.
    const fits = goal ? goal.r / (0.56 * Math.min(roomY, roomX)) - c2.dot(shipDir) : 0, near = 4.2 * squeeze ** 0.3, bay = Math.max(0, shipPos) * (route.len[2 * SEG] - route.len[SEG]) + BAY.deep - 2.6, far = Math.min(bay, clamp(fits, near, near + 0.9 * squeeze));
    out.p.copy(shipAt).addScaledVector(shipDir, -far).addScaledVector(c1, side * (1.6 + Math.sin(t * 0.11) * 0.25 * calm))
      .addScaledVector(UP, far * 0.27 + Math.sin(t * 0.083) * 0.12 * calm);
    keepClear(out.p);
    c1.subVectors(shipAt, out.p);
    c2.subVectors(nextAt, out.p);
    const level = Math.hypot(c1.x, c1.z) || 0.01, yawShip = Math.atan2(c1.x, c1.z);
    let turn = Math.atan2(c2.x, c2.z) - yawShip;
    turn = clamp(Math.atan2(Math.sin(turn), Math.cos(turn)) * 0.5, -Math.atan(roomX * 0.62), Math.atan(roomX * 0.62));
    const yaw = yawShip + turn, rise = clamp(Math.atan2(c1.y, level) + Math.atan(roomY * 0.47), -1.2, 1.2);
    c3.set(Math.sin(yaw) * Math.cos(rise), Math.sin(rise), Math.cos(yaw) * Math.cos(rise)).multiplyScalar(10).add(out.p);
    return look(out, c3, (2 * Math.atan(tanV)) / DEG);
  }

  // Keeping the camera out of the two ships. Their hangars do not count as inside.
  const v4 = new THREE.Vector3(), SLEEK = [[10.6, 9.2, -5.4], [5.2, 7.2, -2.6]], ARMOURED = [[8.4, 10.8, -4.0], [10.2, 11.8, -7.8]];      // half-width, roof and floor, behind and ahead of the waist
  const girth = (craft, z) => (craft.userData.armoured ? ARMOURED[z < -8.5 ? 0 : 1] : SLEEK[z < -11 ? 0 : 1]);
  const inTube = () => Math.abs(v4.x) < BAY.x - 0.3 && v4.y > -0.1 && v4.y < BAY.top - 0.2 && v4.z > 0.3 - BAY.deep;
  const inBay = (at) => [dock, carrier].some((craft) => { v4.copy(at).applyMatrix4(craft.userData.inverse); return inTube() && v4.z < 2.5; });
  function leaveHull(at) {
    for (const craft of [dock, carrier]) {
      v4.copy(at).applyMatrix4(craft.userData.inverse);
      const [wide, roof, floor] = girth(craft, v4.z);
      if (Math.abs(v4.x) > wide || v4.y > roof || v4.y < floor || v4.z < -28.5 || v4.z > 1.8 || inTube()) continue;
      const gaps = [wide - Math.abs(v4.x), roof - v4.y, v4.y - floor, 1.8 - v4.z, v4.z + 28.5], least = gaps.indexOf(Math.min(...gaps));
      if (least === 0) v4.x = (v4.x < 0 ? -1 : 1) * wide; else if (least === 1) v4.y = roof; else if (least === 2) v4.y = floor; else v4.z = least === 3 ? 1.8 : -28.5;
      at.copy(v4.applyMatrix4(craft.userData.rest));
    }
  }

  // Arcing round a planet as the stage is won. k runs 0..1 along the arc.
  function arcPose(out, p, k) {
    // Stand on the side where the road, the arch and the rider are, leaning towards the light.
    const stop = Math.atan2(p.stop.x - p.at.x, p.stop.z - p.at.z), light = Math.atan2(sun.value.x, sun.value.z);
    let turn = light - stop;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const lean = turn < 0 ? -1 : 1, yaw = stop + lean * lerp(-0.15, 0.62, k), pitch = lerp(0.08, 0.34, k);
    const narrow = clamp((W - inset.left - inset.right) / Math.max(1, H - inset.top - inset.bottom), 0.5, 1);
    back(yaw, pitch, c1);
    out.p.copy(p.at).addScaledVector(c1, (p.r * lerp(4.4, 5.9, k)) / narrow);
    keepClear(out.p, p);
    return look(out, c3.copy(p.at).addScaledVector(UP, -p.r * 0.12), 42);
  }

  function keepClear(at, except) {
    for (let i = 0; i < route.n; i++) {
      const p = planets[i];
      if (p === except) continue;
      v1.subVectors(at, p.at);
      const d = v1.length(), least = p.r * 1.5 + 0.4;
      if (d < least) at.addScaledVector(v1.divideScalar(d || 1), least - d);
    }
    v1.subVectors(at, hole.position);                          // and out of the gateway
    if (v1.length() < HOLE_SIZE * 0.6) at.copy(hole.position).addScaledVector(v1.normalize(), HOLE_SIZE * 0.6);
    leaveHull(at);
  }

  const modePose = (out) => (mode === 'bridge' ? bridgePose(out) : chasePose(out, mode === 'dim' ? 1 : 0));

  function applyCamera() {
    camera.position.copy(now.p);
    camera.quaternion.copy(now.q);
    camera.fov = clamp(now.f + fx.fov, 15, 100);
    camera.aspect = W / H;
    if (fx.kick) camera.translateZ(fx.kick);
    camera.setViewOffset(W, H, (inset.right - inset.left) / 2, (inset.bottom - inset.top) / 2, W, H);
    camera.updateMatrixWorld();
    sky.position.copy(camera.position);
    bodies[bodyKind].position.copy(bodyDir).multiplyScalar(1000).addScaledVector(v1.subVectors(camera.position, fit.at), -0.10 / SUN_AWAY);
    glare.position.copy(bodies[bodyKind].position);
  }

  // ---------- one frame ----------

  function update(dt) {
    const damp = (rate) => 1 - Math.exp(-Math.min(dt, 0.1) * rate);
    time.value += Math.min(dt, 0.1) * (mode === 'dim' && !shot ? 0.35 : 1);
    Object.assign(fx, { streak: 0, stretch: 0, speed: 0, tunnel: 0, flash: 0, blur: 0, bloom: 0, engine: 0, fov: 0, fade: 1, kick: 0, hide: false, free: 0, crowd: 0, soft: 0, body: 1, bay: 1, jets: 0, stowed: false, red: 0, shut: 0, spread: 0, heat: 0, dockShut: 0, dockCharge: 0, dockHeat: 0 });
    flashCol.setRGB(1, 1, 1);
    if (insetK < 1) {
      insetK = Math.min(1, insetK + dt / 0.6);
      for (const k in inset) inset[k] = lerp(insetFrom[k], insetTo[k], ease(insetK));
      fitDirty = true;
    }

    // Ship along the road, unless the running shot drives it.
    if (!shot?.drives) {
      shipPos = lerp(shipPos, state.position, damp(2.6));
      if (Math.abs(shipPos - state.position) < 0.0008) shipPos = state.position;
    }
    const chasing = shot ? shot.chase ?? mode !== 'bridge' : mode !== 'bridge';
    shipScale = lerp(shipScale, chasing ? CHASE_RIDER : BRIDGE_RIDER, damp(shot ? 3.2 : 2.4));
    parkShips();
    placeShip();

    blend = Math.min(1, blend + dt / blendTime);
    if (!drag.size && (orbit.spinYaw || orbit.spinPitch)) {    // a flick carries on a little
      steer(orbit.spinYaw * dt, orbit.spinPitch * dt);
      const keep = Math.exp(-dt * 5);
      orbit.spinYaw = Math.abs(orbit.spinYaw) < 0.01 ? 0 : orbit.spinYaw * keep;
      orbit.spinPitch = Math.abs(orbit.spinPitch) < 0.01 ? 0 : orbit.spinPitch * keep;
    }
    const near = 1 - Math.exp(-dt * STEER);
    orbit.yaw = lerp(orbit.yaw, orbit.toYaw, near);
    orbit.pitch = lerp(orbit.pitch, orbit.toPitch, near);
    orbit.zoom *= (orbit.toZoom / orbit.zoom) ** near;
    orbit.pan.lerp(orbit.toPan, near);
    if (shot) stepShot(dt);                                    // may finish, and so clear `shot`
    if (!shot && !fx.hide) {
      modeCamera();
    }
    applyCamera();
    if (fx.free) {                                             // in the tunnel the ship leads the camera
      carrier.position.set(Math.sin(time.value * 1.3) * 0.9, -7.5 + Math.sin(time.value * 1.9) * 0.3, lerp(-42, -60, fx.free)).applyMatrix4(camera.matrixWorld);
      carrier.quaternion.copy(camera.quaternion).multiply(q1.setFromEuler(euler.set(0.05, Math.PI, Math.sin(time.value * 1.1) * 0.16)));
      carrier.scale.set(1, 1, 1);
      carrier.updateMatrixWorld();
    }
    dress(dt, damp);
  }

  function placeShip() {
    routeAt(shipPos, shipAt, shipDir, shipUp);
    ship.position.copy(shipAt).addScaledVector(shipUp, 0.01);
    shipAt.addScaledVector(shipUp, 0.95 * shipScale);           // the camera watches the rider, not the wheels
    v1.crossVectors(shipUp, shipDir).normalize();
    m4.makeBasis(v1, v2.crossVectors(shipDir, v1), shipDir);
    ship.quaternion.setFromRotationMatrix(m4);
    ship.rotateZ(Math.sin(turnOf) * 0.018);
    ship.scale.setScalar(shipScale);
    const next = clamp(Math.floor(shipPos + 1e-4), 0, route.n - 1);
    if (shipPos >= route.n - 1e-3) nextAt.copy(shipAt).addScaledVector(shipDir, 30); else nextAt.copy(planets[next].at);
  }

  // Everything that only changes how things look: uniforms, particles, glow.
  function dress(dt, damp) {
    const t = time.value, dim = mode === 'dim' && !shot, focus = mode !== 'bridge';
    const colours = TRAILS.get(state.trail), nextIndex = shipPos >= route.n - 1e-3 ? -1 : Math.floor(shipPos + 1e-4);
    system.visible = !fx.hide;
    trail.visible = !fx.hide && !fx.stowed;
    layers[1].visible = layers[2].visible = shells[0].visible = shells[1].visible = galaxies.visible = fx.tunnel < 0.5;
    bodyU.uA.value.copy(nebA.value); bodyU.uB.value.copy(nebB.value);
    bodyU.uPower.value = fx.body * (focus && !shot ? 0.95 : 1.15);
    bodies[bodyKind].visible = glare.visible = fx.tunnel < 0.5;

    const beat = t * 0.06;
    driveRing.rotation.z = beat;
    dressShip(freshShip, 1, fx.spread, fx.shut, fx.heat, dt, focus);
    if (dock.userData.armoured) dressShip(spentShip, fx.dockCharge, fx.dockCharge, fx.dockShut, fx.dockHeat, dt, focus);
    dock.visible = !fx.hide;
    carrier.visible = !fx.hide || fx.free > 0;
    faceHole();
    bayGlow.value = lerp(bayGlow.value, (focus ? 0.7 : 1) * fx.bay, damp(3));
    jets.value = 0.45 + fx.jets;
    for (const lamp of bayLamps) lamp.visible = !focus;
    ship.visible = !fx.stowed;
    traffic.visible = !dim;
    layComet(focus);
    ridden.value = shipPos;
    legCount.value = route.n;
    gain.value = lerp(gain.value, shot?.planet ? (theme.value === 2 ? 0.55 : 0.75) : focus ? 0.5 : focusAt !== null ? 0.75 : 1, damp(2));   // close and for a long time: softer
    roadMat.uniforms.uRoll.value = roll.value;
    gate.material.uniforms.uLit.value = lerp(gate.material.uniforms.uLit.value, focus ? 0.10 : 0.55, damp(shot ? 5 : 2));   // no glare in a long session
    for (let i = 0; i < route.n; i++) {
      const st = state.stages[i], p = planets[i];
      legs.value[i].set(st.done && shipPos >= i + 0.999 ? LANES.get(st.lane) : colours[0]);
      p.body.rotation.y = t * p.spin;
      p.deck.rotation.copy(p.body.rotation);
      if (!(shot?.planet === p)) p.reveal.value = Math.abs(p.want - p.reveal.value) < 0.004 ? p.want : lerp(p.reveal.value, p.want, damp(3));
      p.live = lerp(p.live, i === nextIndex ? 1 : 0, damp(3));
      p.u.uLive.value = p.live;
      p.hu.uTarget.value = p.live * (shot?.planet === p ? 1 - smooth(0.6, 1.6, shot.t) : 1) * (dim ? 0.35 : focus ? 0.5 : 1);
      p.hu.uPulse.value = i === nextIndex && pulseAge < 1.4 ? Math.sin((pulseAge / 1.4) * Math.PI) ** 2 : 0;
      p.ru.uLit.value = p.reveal.value;
      if (p.ring.visible) p.ring.rotation.z = t * 0.03;
      const won = p.reveal.value, c = p.lane.value, r = p.r * 1.62, tilt = 0.5 + i * 0.7;
      for (let k = 0; k < BEACON; k++) {
        const at = (i * BEACON + k) * 3, g = t * 0.55 + i * 2.1 - k * 0.045, y = Math.sin(g) * Math.sin(tilt), f = won * (k ? 0.5 * (1 - k / BEACON) ** 2 : 2.4);
        beaconAt[at] = p.at.x + Math.cos(g) * r; beaconAt[at + 1] = p.at.y + y * r * 0.6; beaconAt[at + 2] = p.at.z + Math.sin(g) * r;
        beaconCol[at] = lerp(c.r, 1, k ? 0 : 0.5) * f; beaconCol[at + 1] = lerp(c.g, 1, k ? 0 : 0.5) * f; beaconCol[at + 2] = lerp(c.b, 1, k ? 0 : 0.5) * f;
      }
    }
    beaconGeo.setDrawRange(0, route.n * BEACON);
    beaconGeo.attributes.position.needsUpdate = beaconGeo.attributes.color.needsUpdate = true;

    engineLevel = lerp(engineLevel, dim ? 0.35 : focus ? 0.62 : state.focusing ? 0.6 : 0.36, damp(2));
    engine.value = (engineLevel + fx.engine) * (0.96 + 0.04 * Math.sin(t * (dim ? 1 : 5)));
    flare.material.uniforms.uPower.value = 0.16 + engine.value * 0.22;
    flare.material.uniforms.uSize.value = ship.scale.x * (0.34 + engine.value * 0.22);
    cadence = lerp(cadence, dim ? 3.6 : focus ? 6.6 : 2.6, damp(1.6));
    const spin = (cadence + fx.engine * 5) * Math.min(dt, 0.1);
    turnOf = (turnOf + spin) % TAU;
    wheelTurn = (wheelTurn + spin * 2.75) % TAU;
    roll.value = (roll.value + spin * (focus ? 0.045 : 0.03)) % 1000;
    chase.value = lerp(chase.value, dim ? 0.25 : focus ? 0.6 : 0.35, damp(1.5));
    pedal();
    crowdPower.value = fx.crowd;
    crowd.visible = fx.crowd > 0.01;
    layTrail(focus);

    burstAge += dt; shockAge += dt; beamAge += dt; pulseAge += dt;
    sparks.visible = burstAge < 3.8;
    burstU.uAge.value = burstAge;
    shockProg.value = clamp(shockAge / shockLife, 0, 1);
    for (const s of shocks) s.visible = shockAge < shockLife;
    beam.visible = beamAge < 1.6;
    if (beam.visible) layBeam();

    travel.value = (travel.value + (fx.speed + (focus ? (dim ? 0.25 : 1.6) : 0)) * Math.min(dt, 0.1)) % 1e5;
    streakU.uPower.value = fx.streak + (focus && !fx.streak ? (dim ? 0.2 : 0.38) : 0);
    streakU.uStretch.value = fx.stretch;
    streaks.visible = streakU.uPower.value > 0.004;
    tunnelU.uPower.value = fx.tunnel;
    mouth.material.uniforms.uPower.value = fx.tunnel * 0.9;
    tunnel.visible = mouth.visible = fx.tunnel > 0.004;
    if (skyU.uPanorama.value !== blank && skyU.uMix.value < 1) skyU.uMix.value = Math.min(1, skyU.uMix.value + Math.min(dt, 0.1) / 1.4);
    for (const m of shells) m.material.opacity = m.userData.power * (1 - 0.55 * skyU.uMix.value);
    skyU.uLight.value = 1 - 0.85 * clamp(fx.tunnel, 0, 1);

    // Where the great body's light falls in the picture, for shafts and the lens streak.
    v1.copy(bodies[bodyKind].position).add(sky.position);
    const ahead = v2.copy(v1).applyMatrix4(camera.matrixWorldInverse).z < 0;
    v1.project(camera);
    const inFrame = ahead ? 1 - smooth(0.9, 1.7, Math.max(Math.abs(v1.x), Math.abs(v1.y))) : 0;

    bright = lerp(bright, dim ? 0.2 : 1, damp(2.2));
    const g = grade.uniforms;
    g.uTime.value = dim ? Math.floor(t * 4) / 4 : t;
    g.uBright.value = bright;
    g.uFade.value = fx.fade;
    g.uFlash.value = clamp(fx.flash, 0, 1);
    g.uRed.value = fx.red;
    g.uBlur.value = tier === 'low' ? 0 : fx.blur;
    g.uGrain.value = dim ? 0.05 : focus ? 0.09 : 0.13;
    g.uCA.value = 1 + fx.blur * 6;
    g.uSunAt.value.set(v1.x * 0.5 + 0.5, v1.y * 0.5 + 0.5);
    g.uSunCol.value.copy(starCol.value);
    g.uAspect.value = W / H;
    g.uRays.value = tier === 'low' || fx.tunnel > 0.01 || dim ? 0 : inFrame * (focus ? 0.5 : 1);
    softness = lerp(softness, tier === 'low' ? 0 : shot ? fx.soft : focusAt !== null && mode === 'bridge' ? 0.85 : 0, damp(3));
    g.uSoft.value = softness;
    const sharp = shot?.planet ?? (focusAt !== null ? planets[focusAt] : null);
    if (sharp) {
      const at = screenOf(planets.indexOf(sharp));
      g.uSharp.value.set(at.x / W, 1 - at.y / H, Math.max(0.12, (at.r / H) * 1.25));
    }
    g.uCentre.value.set(0.5 + (inset.left - inset.right) / 2 / W, 0.5 + (inset.bottom - inset.top) / 2 / H);
    bloom.strength = 0.5 + fx.bloom;
    px.value = (H * ratio) / (2 * Math.tan((camera.fov * DEG) / 2));
  }

  let softness = 0;

  // Turn the gateway to the camera, keep its disc level in the world, and pick the traced view that fits.
  function faceHole() {
    v1.subVectors(camera.position, hole.position).normalize();
    v2.copy(holeUp).addScaledVector(v1, -holeUp.dot(v1));
    if (v2.lengthSq() < 1e-4) v2.copy(UP);
    v2.normalize();
    hole.quaternion.setFromRotationMatrix(m4.makeBasis(v3.crossVectors(v2, v1), v2, v1));
    const tilt = clamp(Math.asin(clamp(holeUp.dot(v1), -1, 1)) / DEG, -90, 90), high = Math.abs(tilt);
    let k = 0;
    while (k < 2 && high > HOLE_TILTS[k + 1]) k++;
    holeU.uView.value.set(k, smooth(0.25, 0.75, (high - HOLE_TILTS[k]) / (HOLE_TILTS[k + 1] - HOLE_TILTS[k])));
    holeU.uFlip.value = tilt < 0 ? -1 : 1;
  }

  // Now and then a comet, far out. Only in the wide shot.
  function layComet(focus) {
    const cycle = time.value / 23, n = Math.floor(cycle), k = (cycle - n) * 3.4, rnd = seeded(n + 900);
    comet.visible = !focus && !fx.hide && k < 1;
    if (!comet.visible) return;
    const a0 = rnd() * TAU, high = lerp(0.12, 0.75, rnd()), go = rnd() < 0.5 ? 1 : -1, at = (u, out) => { const w = a0 + go * u * 0.8; return out.set(Math.sin(w) * 1900, 1900 * (high - u * 0.35), Math.cos(w) * 1900); };
    at(k, cometU.uHead.value);
    at(k - 0.22, cometU.uTail.value);
    cometU.uPower.value = Math.sin(k * Math.PI) ** 2 * 0.8;
  }

  function layTrail(focus) {
    const reach = (focus ? 6.5 : 11) / Math.max(6, route.len[(Math.min(route.n, Math.floor(shipPos)) + 2) * SEG] - route.len[(Math.min(route.n, Math.floor(shipPos)) + 1) * SEG]);
    const lift = ship.scale.x * 0.10, legLength = (focus ? 6.5 : 11) / reach, tail = (0.62 * ship.scale.x) / legLength;
    let length = 0;
    for (let i = 0; i < TRAIL_N; i++) {
      const k = i / (TRAIL_N - 1);
      routeAt(shipPos - tail - k * reach, v1, v2, v3);
      v1.addScaledVector(v3, lift + (0.30 + 0.12 * Math.sin(k * 7 - time.value * 1.8)) * k * ship.scale.x);
      if (i) length += c1.distanceTo(v1);
      c1.copy(v1);
      setCross(trailGeo, 'aTan', i, v1, v2, k, length);
    }
    touch(trailGeo, 'aTan');
    trailU.uW.value = ship.scale.x * (trailU.uCount.value > 2 ? 0.26 : 0.20);
    trailU.uPower.value = 0.65 + engine.value * 0.4;
  }

  function layBeam() {
    v1.copy(nextAt).sub(shipAt);
    const length = v1.length(), dir = v1.divideScalar(length || 1);
    for (let i = 0; i < 24; i++) setCross(beamGeo, 'aTan', i, v2.copy(shipAt).addScaledVector(dir, (i / 23) * length), dir, i / 23, (i / 23) * length);
    touch(beamGeo, 'aTan');
    beamU.uAge.value = beamAge;
  }

  function render() {
    renderer.info.reset();
    composer.render(0);
  }

  // Draw one complete frame with nothing in transit; used whenever the loop is not running.
  function still() {
    if (dead || lost || W < 1 || H < 1) return;
    if (!builtKey) reflect(true);
    Object.assign(inset, insetTo);
    insetK = 1;
    blend = 1;
    fitDirty = true;
    shipPos = state.position;
    shipScale = mode === 'bridge' ? BRIDGE_RIDER : CHASE_RIDER;
    bright = mode === 'dim' ? 0.2 : 1;
    burstAge = shockAge = beamAge = pulseAge = 9;
    planets.forEach((p, i) => { p.reveal.value = p.want; p.live = i === Math.floor(shipPos + 1e-4) ? 1 : 0; });
    update(0);
    render();
  }

  function tick(stamp) {
    raf = looping() ? requestAnimationFrame(tick) : 0;
    const cap = 1000 / (shot || blend < 1 ? 60 : FPS_CAP[mode]);
    if (!raf || stamp - lastFrame < cap - 4) return;
    const dt = clamp((stamp - lastFrame) / 1000, 0, 1);
    lastFrame = stamp;
    watchSpeed(dt);
    const cool = !shot && blend >= 1 ? mode : 'bridge';
    if (cool !== cooled) { cooled = cool; applyTier(); }
    update(dt);
    render();
    if (heavy) { heavy = false; lastFrame = performance.now(); }
  }
  let cooled = 'bridge', heavy = false;     // `heavy` marks a frame that rebuilt a system, whose cost is not play time

  function sync() {
    if (!looping()) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) {
      lastFrame = performance.now() - 17;
      slow = { time: 0, worst: 0, frames: 0 };
      raf = requestAnimationFrame(tick);
    }
  }

  // Show a change now: the loop will pick it up, or a still is drawn.
  function refresh() {
    if (dead || lost || W < 1) return;
    if (!looping() && !document.hidden) still();
    sync();
  }

  // ---------- shots ----------

  function burst(at, scale, colours, shockSize, life) {
    burstAge = 0; shockAge = 0; shockLife = life;
    sparks.position.copy(at);
    burstU.uScale.value = scale;
    colours.forEach((c, i) => burstU.uCols.value[i].set(c));
    shockA.value.set(colours[0]);
    shockB.value.set(colours[1]);
    shocks.forEach((s, i) => { s.position.copy(at); s.material.uniforms.uSize.value = shockSize * (i ? 1.5 : 0.8); });
    shocks[1].rotation.set(-Math.PI / 2 + 0.35, 0.25, 0);
  }

  // Line the last third of a leg with people.
  function seatCrowd(goal) {
    const rnd = seeded(goal + 300);
    for (let i = 0; i < CROWD; i++) {
      routeAt(goal - 0.16 * rnd() ** 1.4, v1, v2, v3);
      c1.crossVectors(v3, v2).normalize();
      v1.addScaledVector(c1, (i % 2 ? 1 : -1) * (ROAD_W + lerp(0.35, 1.5, rnd()))).addScaledVector(v3, lerp(0.1, 0.9, rnd()));
      crowdGeo.attributes.position.setXYZ(i, v1.x, v1.y, v1.z);
    }
    crowdGeo.attributes.position.needsUpdate = true;
  }

  // Each shot: length, cues [seconds, name], the mode it ends in, frame(t), and finish() for its end state.
  const SHOTS = {
    intro(payload) {
      const k = payload?.short ? 0.4 : 1;
      return {
        dur: 4.5 * k, mode: 'bridge', cues: [[0, 'intro:start'], [1.55 * k, 'intro:reveal'], [4.5 * k, 'intro:end']],
        frame(t) {
          // Out of the dark at speed, in over the carrier's hull, then up and back to the whole tour.
          const s = t / k, rush = smooth(0.05, 0.5, s) * (1 - smooth(1.15, 2.0, s)), skim = smooth(0.9, 3.0, s);
          bridgePose(a, 1);
          const along = s < 1.55 ? lerp(-330, -27, outCubic(s / 1.55)) : lerp(-27, -3, (s - 1.55) / 2.2);
          b.p.set(lerp(3.5, 6.4, skim), lerp(14, 9.4, skim), along).applyMatrix4(dock.matrixWorld);
          look(b, c3.set(lerp(0, 3, skim), lerp(1, 2, skim), along + 26).applyMatrix4(dock.matrixWorld), 62);
          const up = ease((s - 1.75) / 2.7);
          now.p.lerpVectors(b.p, a.p, up); now.p.y += Math.sin(up * Math.PI) * 7;
          now.q.slerpQuaternions(b.q, a.q, ease((s - 1.7) / 2.3)); now.f = lerp(62, a.f, up);
          fx.fade = smooth(0, 0.5, s);
          fx.streak = rush * 1.25; fx.stretch = rush * 1.5; fx.speed = 40 + rush * 230;
          fx.blur = rush * 0.12; fx.bloom = bump(s, 1.6, 0.3, 0.7) * 0.25;
        },
      };
    },

    launch() {
      return {
        dur: 3.6, mode: 'focus', chase: true,
        cues: [[0, 'launch:3'], [0.7, 'launch:2'], [1.4, 'launch:1'], [2.1, 'launch:ignite'], [3.6, 'launch:end']],
        frame(t) {
          const k = ease(t / 2.05), fire = t < 2.1 ? 0 : t - 2.1, on = t < 2.1 ? 0 : 1;
          chasePose(a);
          if (inBay(a.p)) {                                    // from the carrier: a look into the bay, a cut, then behind the rider
            if (t < 0.7) {
              b.p.set(0.95, 1.35, 8.2 - t * 3.2).applyMatrix4(dock.matrixWorld);
              look(b, shipAt, 40);
              const cutTo = smooth(0.12, 0.30, t);
              copyPose(now, cutTo < 0.5 ? from : b);
              fx.fade = Math.min(1, Math.abs(cutTo - 0.5) * 2.4) * (1 - smooth(0.62, 0.70, t));
            } else {
              const creep = ease((t - 0.7) / 1.5);
              b.p.copy(shipAt).addScaledVector(shipDir, -3.1).addScaledVector(UP, -0.35).addScaledVector(v1.crossVectors(shipDir, UP), -0.95);
              look(b, c3.copy(shipAt).addScaledVector(shipDir, 3).addScaledVector(UP, 0.1), 58);
              mixPose(now, b, a, creep);
              fx.fade = smooth(0.70, 0.86, t);
            }
          } else gazeMix(now, from, a, k, shipAt, 4);          // swing in over the top
          for (const c of [0.02, 0.72, 1.42]) fx.engine += bump(t, c + 0.12, 0.08, 0.22) * 0.35;
          fx.engine += on * Math.exp(-fire * 1.9) * 2.1;
          fx.streak = on * smooth(0, 0.1, fire) * (1 - smooth(0.5, 1.4, fire)) * 1.1;
          fx.stretch = fx.streak * 0.9; fx.speed = fx.streak * 210;
          fx.bloom = on * smooth(0, 0.08, fire) * Math.exp(-fire * 2.6) * 0.6;
          fx.fov = on * smooth(0, 0.18, fire) * Math.exp(-fire * 2.4) * 13;
          fx.kick = on * Math.sin(Math.min(1, fire / 0.9) * Math.PI) * Math.exp(-fire * 1.5) * 0.9;
          fx.blur = on * smooth(0, 0.1, fire) * Math.exp(-fire * 3.4) * 0.12;
        },
      };
    },

    arrive(payload) {
      const next = payload && typeof payload === 'object' && payload.state ? normalise(payload.state) : state;
      if (next.systemIndex !== state.systemIndex || next.stages.length !== state.stages.length) adopt(next);
      const index = clamp(Math.ceil(next.position) - 1, 0, next.stages.length - 1), p = planets[index], goal = index + 1;
      const start = shipPos > goal - 0.03 || shipPos < index ? goal - 0.16 : Math.max(shipPos, goal - 0.22);
      const lane = LANES.get(next.stages[index].lane);
      p.reveal.value = 0;                                      // even if the host has already lit it
      seatCrowd(goal);
      p.u.uFrom.value.copy(p.stop).sub(p.at).normalize();
      return {
        dur: 6, mode: 'bridge', chase: true, drives: true, holds: true, planet: p, state: next,
        cues: [[0, 'arrive:approach'], [2.2, 'arrive:flare', () => adopt(next, p)],
          [2.6, 'arrive:burst', () => burst(p.at, p.r * 5.6, [lane, INK, YELLOW, RED, GREEN], p.r * 4.6, 1.7)], [6, 'arrive:end']],
        frame(t) {
          shipPos = lerp(start, goal, 1 - (1 - clamp(t / 2.25, 0, 1)) ** 2.4);
          placeShip();
          arcPose(a, p, smooth(0.2, 4.4, t));
          gazeMix(b, from, a, ease(t / 1.7), p.at);
          if (t > 4) gazeMix(now, b, bridgePose(a), ease((t - 4) / 2), p.at, 4); else copyPose(now, b);
          if (t > 4.4) shot.chase = false;
          fx.engine = bump(t, 0.5, 0.4, 1.1) * 0.8;
          fx.speed = 90; fx.streak = bump(t, 0.7, 0.4, 0.6) * 0.5; fx.stretch = 0.35;
          fx.crowd = smooth(0.1, 0.7, t) * (1 - smooth(3.6, 5, t));
          fx.soft = smooth(1.2, 2, t) * (1 - smooth(4, 4.8, t)) * 0.8;
          if (t > 2.2) p.reveal.value = Math.max(p.reveal.value, outCubic((t - 2.2) / 1.5));
          flashCol.set(lane).lerp(white, 0.55);
          fx.flash = t < 2.2 ? 0 : smooth(2.2, 2.28, t) * Math.exp(-(t - 2.28) * 4) * 0.30;
          fx.bloom = bump(t, 2.4, 0.15, 0.5) * 0.2;
        },
        finish() { p.reveal.value = p.want; },
      };
    },

    // The rider boards the horizon ship; its doors shut, its field comes up, it dives through the gateway, and
    // it comes to rest at the start of the next system, spent.
    jump(payload) {
      const next = payload && typeof payload === 'object' && payload.state ? normalise(payload.state)
        : normalise({ systemIndex: state.systemIndex + 1, stages: state.stages.map(() => ({ done: false })), position: 0, trail: state.trail, lap: state.lap + (state.systemIndex === 3 ? 1 : 0) });
      const CROSS = 4.7, EXIT = 6.9, END = 9.4, first = Math.max(shipPos, route.n - 0.25);
      const mid = new THREE.Vector3(), start = new THREE.Vector3(), goal = new THREE.Vector3(), arm = new THREE.Vector3(), turned = new THREE.Quaternion(), rest = new THREE.Quaternion();
      let swapped = false;
      carrier.userData.rest.decompose(start, rest, arm);
      start.add(arm.set(0, 2, -12).applyQuaternion(rest));
      goal.copy(hole.position);
      turned.setFromRotationMatrix(m4.lookAt(goal, start, UP));
      return {
        dur: END, mode: 'bridge', chase: false, holds: true, drives: true, state: next,
        cues: [[0, 'jump:charge'], [CROSS, 'jump:tunnel'], [EXIT, 'jump:exit', () => { swapped = true; builtKey = ''; adopt(next); heavy = true; shipScale = BRIDGE_RIDER; }], [END, 'jump:end']],
        frame(t) {
          if (swapped) {
            const late = 85 * (1 - outCubic((t - EXIT) / 1.75)), settled = ease((t - EXIT - 0.75) / 1.6), rush = 1 - smooth(EXIT, EXIT + 0.9, t);
            shipPos = state.position - (state.position < 0.01 ? 0.45 * (1 - smooth(EXIT + 1.3, EXIT + 2.4, t)) : 0);
            fx.stowed = t < EXIT + 1.2;
            placeShip();
            parkShips(late);
            fx.bay = smooth(EXIT + 0.9, EXIT + 1.5, t); fx.jets = (1 - smooth(EXIT + 0.5, EXIT + 1.6, t)) * 1.5;
            fx.dockShut = 1 - smooth(EXIT + 0.7, EXIT + 1.35, t); fx.dockCharge = 1 - smooth(EXIT + 0.45, EXIT + 1.7, t); fx.dockHeat = (1 - smooth(EXIT + 0.6, EXIT + 2.3, t)) ** 1.5;
            bridgePose(a, 1);
            // Stand by the berth as it slides in, then rise to the whole tour.
            b.p.set(lerp(-19, -15, smooth(EXIT, EXIT + 1.6, t)), 5.5, 15).applyMatrix4(dock.userData.rest);
            look(b, c3.set(0, 1.5, -8).applyMatrix4(dock.matrixWorld), 58);
            mixPose(now, b, a, settled);
            now.p.y += Math.sin(settled * Math.PI) * 5;
            fx.flash = 1 - smooth(EXIT + 0.05, EXIT + 0.75, t);
            fx.streak = rush; fx.stretch = rush * 1.2; fx.speed = rush * 260; fx.blur = rush * 0.10;
            return;
          }
          const aboard = smooth(0, 1.5, t), swing = ease((t - 1.75) / 1.5), dive = clamp((t - 2.2) / (CROSS - 2.2), 0, 1) ** 2.6, inside = smooth(CROSS - 0.04, CROSS + 0.14, t);
          shipPos = lerp(first, route.n + 0.93, aboard);
          shipScale = BRIDGE_RIDER;
          placeShip();
          fx.stowed = t > 1.55;
          fx.engine = 1 - smooth(1.1, 1.6, t);
          // The ship, turned about its middle.
          mid.copy(start).lerp(goal, dive * 0.985);
          mid.y += Math.sin(Math.min(1, swing) * Math.PI * 0.5) * 4.5 * (1 - dive);
          carrier.quaternion.slerpQuaternions(rest, turned, swing);
          carrier.rotateZ(Math.sin(swing * Math.PI) * 0.5);
          carrier.scale.set(1 - dive * 0.45, 1 - dive * 0.45, 1 + dive * 1.6);
          carrier.position.copy(mid).sub(arm.set(0, 2, -12).applyQuaternion(carrier.quaternion));
          carrier.updateMatrixWorld();
          fx.bay = 1 - smooth(1.4, 1.9, t); fx.jets = swing * 0.8 + dive * 2;
          fx.shut = smooth(1.35, 1.85, t); fx.spread = ease((t - 1.8) / 1.1); fx.heat = smooth(3.4, CROSS, t);      // sealed, shielded, and only then the dive
          // Beside the bay, then falling in behind.
          a.p.set(lerp(9.5, 19, smooth(1.3, 2.4, t)), lerp(3.4, 5.5, smooth(1.3, 2.4, t)), lerp(10.5, 16, smooth(1.3, 2.4, t))).applyMatrix4(carrier.userData.rest);      // back off as the bow comes round
          look(a, c3.copy(start).lerp(shipAt, 0.45 * (1 - swing)), 50);
          c1.subVectors(goal, start).normalize();
          b.p.copy(mid).addScaledVector(c1, -lerp(35, 52, dive)).addScaledVector(UP, lerp(9, 11, dive));
          look(b, c3.copy(mid).lerp(goal, lerp(0.35, 0.8, dive)), lerp(50, 74, dive));
          mixPose(a, a, b, ease((t - 2.1) / 1.5));
          mixPose(now, from, a, ease(t / 0.95));
          const pull = smooth(3.1, CROSS, t);
          fx.streak = pull ** 2 * 1.1; fx.stretch = pull ** 2 * 1.9; fx.speed = 20 + pull ** 2 * 260;
          fx.blur = pull ** 3 * 0.12 * (1 - inside * 0.6);
          fx.red = smooth(3.5, CROSS - 0.1, t) * 0.75 * (1 - smooth(CROSS, CROSS + 0.7, t));
          fx.fade = 1 - bump(t, CROSS, 0.13, 0.10) * 0.96;      // the horizon itself is dark
          fx.hide = inside > 0.5;
          fx.free = inside > 0.5 ? Math.max(0.01, ease((t - CROSS) / (EXIT - CROSS))) : 0;
          if (fx.hide) { now.f = 60; }
          fx.tunnel = inside * lerp(0.7, 1.15, smooth(CROSS, EXIT, t));
          fx.fov = smooth(EXIT - 0.6, EXIT, t) * 22;
          fx.bloom = inside * 0.05;
          fx.flash = smooth(EXIT - 0.36, EXIT - 0.02, t);
          flashCol.copy(nebB.value).lerp(white, smooth(EXIT - 0.36, EXIT - 0.1, t));
        },
      };
    },

    level() {
      return {
        dur: 2, keeps: true,
        cues: [[0, 'level:burst', () => { burst(shipAt, ship.scale.x * 1.9, [CYAN, VIOLET, INK, CYAN, VIOLET], ship.scale.x * 2.6, 1.5); }]],
        frame(t) { modeCamera(); fx.engine = bump(t, 0.15, 0.1, 0.5) * 0.7; fx.bloom = bump(t, 0.12, 0.1, 0.5) * 0.2; },
      };
    },

    golive(payload) {
      const lane = LANES.get(payload?.lane) || LANES.get('work');
      return {
        dur: 1.6, keeps: true,
        cues: [[0, 'golive:beam', () => { beamAge = 0; pulseAge = -0.35; beamU.uCol.value.set(lane); }]],
        frame(t) { modeCamera(); fx.fov = -2.6 * Math.sin(clamp(t / 1.6, 0, 1) * Math.PI) ** 2; fx.engine = bump(t, 0.1, 0.1, 0.4) * 0.5; fx.bloom = bump(t, 0.45, 0.15, 0.5) * 0.18; },
      };
    },
  };
  const white = lin(WHITE);

  function modeCamera() {
    if (blend >= 1) modePose(now);
    else if (crossing) gazeMix(now, from, modePose(b), ease(blend), shipAt, 2);
    else mixPose(now, from, modePose(b), ease(blend));
  }

  // Take on a new state in the middle of a shot. `keep` is a planet whose reveal the shot is animating.
  function adopt(next, keep = null) {
    state = next;
    const was = keep ? keep.reveal.value : 0;
    reflect(false);
    if (keep) keep.reveal.value = was;
  }

  function fire(upTo) {
    while (shot && shot.at < shot.cues.length && shot.cues[shot.at][0] <= upTo) {
      const [, name, act] = shot.cues[shot.at++];
      act?.();
      cue(name);
    }
  }

  function stepShot(dt) {
    const current = shot;
    shot.t = Math.min(shot.dur, shot.t + (shot.fresh ? 0 : dt));
    shot.fresh = false;
    fire(shot.t);
    if (shot !== current) { modeCamera(); return; }           // a cue handler skipped or replaced this shot
    shot.frame(shot.t);
    if (shot.t >= shot.dur) endShot(true);
  }

  function endShot(natural) {
    const s = shot;
    if (!s) return;
    if (s.state && state !== s.state) adopt(s.state);
    s.finish?.();
    if (s.planet) s.planet.reveal.value = s.planet.want;
    shot = null;
    if (!s.keeps) { mode = queuedMode ?? s.mode; focusAt = null; level(); }
    queuedMode = null;
    if (queued) { const next = queued; queued = null; state = next; reflect(false); }
    if (s.drives) shipPos = state.position;
    parkShips();
    if (natural && (s.keeps || mode === s.mode)) { if (!s.keeps) blend = 1; } else startBlend(0.6);
    slow = { time: 0, worst: 0, frames: 0 };
    if (!natural) {                                            // skipping still tells the host the shot is over
      const last = s.cues[s.cues.length - 1];
      if (s.at < s.cues.length && last[1].endsWith(':end')) cue(last[1]);
    }
    s.resolve();
  }
  let queuedMode = null;

  function play(name, payload) {
    if (dead || !Object.hasOwn(SHOTS, name)) return Promise.resolve();
    if (shot) endShot(false);
    if (!builtKey) reflect(true);
    if (!running || reduceQuery.matches || lost || W < 1) return playStill(name, payload);
    const small = name === 'level' || name === 'golive';       // these leave the camera with the user
    if (!small) { drag.clear(); startBlend(1); level(); }
    else if (blend >= 1) startBlend(0.01);
    const made = SHOTS[name](payload);
    if (name === 'intro') { focusAt = null; mode = 'bridge'; shipPos = state.position; }
    return new Promise((resolve) => {
      shot = Object.assign(made, { name, t: 0, at: 0, fresh: true, resolve });
      sync();
    });
  }

  // No motion: end state, every cue in order, one still.
  function playStill(name, payload) {
    const made = SHOTS[name](payload);
    if (made.state) { state = made.state; reflect(true); }
    if (made.mode) { mode = made.mode; focusAt = null; }
    if (!document.hidden) still();
    for (const [, label] of made.cues) cue(label);
    return Promise.resolve();
  }

  // ---------- pointer ----------

  const drag = new Map();             // pointers that are down, by id
  let pinch = 0;
  const steerable = () => mode === 'bridge' && (!shot || shot.keeps) && looping();

  // Forget where the user steered. Callers start a blend, so the picture eases rather than jumps.
  function level() {
    orbit.yaw = orbit.pitch = orbit.toYaw = orbit.toPitch = orbit.spinYaw = orbit.spinPitch = 0;
    orbit.zoom = orbit.toZoom = 1;
    orbit.pan.set(0, 0, 0);
    orbit.toPan.set(0, 0, 0);
  }

  function steer(yaw, pitch) {
    orbit.toYaw += yaw;                                        // all the way round, as often as you like
    orbit.toPitch = clamp(orbit.toPitch + pitch, fit.low, fit.high);
  }

  // Slide the point being looked at by a distance on screen, in CSS px.
  function slide(dx, dy) {
    const unit = (2 * Math.tan((FOV * DEG) / 2) * reach() * orbit.toZoom) / Math.max(1, H), e = camera.matrixWorld.elements;
    orbit.toPan.addScaledVector(v1.set(e[0], e[1], e[2]), -dx * unit).addScaledVector(v1.set(e[4], e[5], e[6]), dy * unit);
    orbit.toPan.clampLength(0, focusAt === null ? fit.dist * 0.75 : planets[focusAt].r * 2);
  }

  const nearest = () => CLOSEST / Math.max(CLOSEST, fit.dist);

  // How far away, along the view, is the part of the road or the planet nearest to a point on screen?
  function depthUnder(x, y) {
    let depth = 0, least = Infinity;
    const e = camera.projectionMatrix.elements, consider = (p, r) => {
      v1.copy(p).applyMatrix4(camera.matrixWorldInverse);
      if (v1.z > -1) return;
      const px1 = ((v1.x * e[0] + v1.z * e[8]) / -v1.z * 0.5 + 0.5) * W, py = (0.5 - (v1.y * e[5] + v1.z * e[9]) / -v1.z * 0.5) * H, off = Math.max(0, Math.hypot(px1 - x, py - y) - (e[5] * r * H) / 2 / -v1.z);
      if (off < least - 2 || (off < least + 2 && -v1.z < depth)) { least = Math.min(least, off); depth = -v1.z; }
    };
    for (let i = 0; i < route.n; i++) consider(planets[i].at, planets[i].r);
    for (let i = SEG; i <= (route.n + 1) * SEG; i += 6) consider(route.p[i], 1);
    return depth;
  }

  // Zoom towards whatever is under (x, y) on the way in, and drift home on the way out.
  function zoomBy(k, x, y) {
    const was = orbit.toZoom;
    orbit.toZoom = clamp(was * k, focusAt === null ? nearest() : 0.3, focusAt === null ? ZOOM_FAR : 3);
    const f = orbit.toZoom / was, box = canvas.getBoundingClientRect(), e = camera.matrixWorld.elements;
    if (f < 1 && Number.isFinite(x)) {
      const px1 = x - box.left, py = y - box.top, away = reach() * was, depth = focusAt === null ? clamp(depthUnder(px1, py) || away, away * 0.4, away * 2.2) : away;
      const unit = (2 * Math.tan((FOV * DEG) / 2) * depth) / Math.max(1, H), dx = (px1 - (inset.left + W - inset.right) / 2) * unit, dy = -(py - (inset.top + H - inset.bottom) / 2) * unit;
      v2.set(e[0], e[1], e[2]).multiplyScalar(dx).addScaledVector(v1.set(e[4], e[5], e[6]), dy).addScaledVector(v1.set(e[8], e[9], e[10]), away - depth);
      orbit.toPan.addScaledVector(v2, 1 - f);
      orbit.toPan.clampLength(0, focusAt === null ? fit.dist * 0.75 : planets[focusAt].r * 2);
    } else if (f > 1) orbit.toPan.multiplyScalar(1 / f);
  }

  function onDown(e) {
    if (!steerable()) return;
    drag.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: e.button > 0 || e.shiftKey, at: e.timeStamp });
    orbit.spinYaw = orbit.spinPitch = pinch = 0;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer has already gone */ }
  }
  function onMove(e) {
    const p = drag.get(e.pointerId);
    if (!p || !steerable()) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y, gone = clamp((e.timeStamp - p.at) / 1000, 0.004, 0.1);
    p.x = e.clientX; p.y = e.clientY; p.at = e.timeStamp;
    if (drag.size > 1) {                                       // two fingers: pinch to zoom, move together to pan
      const [m, n] = [...drag.values()], gap = Math.hypot(m.x - n.x, m.y - n.y);
      if (pinch) zoomBy(pinch / Math.max(20, gap), (m.x + n.x) / 2, (m.y + n.y) / 2);
      pinch = gap;
      slide(dx / 2, dy / 2);
      return;
    }
    if (p.pan) { slide(dx, dy); return; }
    const yaw = (-dx / Math.max(320, Math.min(W, 1100))) * Math.PI * 1.15, pitch = (dy / Math.max(320, H)) * 1.9;
    steer(yaw, pitch);
    const mixing = 1 - Math.exp(-gone * 30);
    orbit.spinYaw = lerp(orbit.spinYaw, clamp(yaw / gone, -5, 5), mixing);
    orbit.spinPitch = lerp(orbit.spinPitch, clamp(pitch / gone, -3, 3), mixing);
  }
  function onUp(e) {
    const p = drag.get(e.pointerId);
    if (!p) return;
    if (e.timeStamp - p.at > 70 || p.pan || drag.size > 1) orbit.spinYaw = orbit.spinPitch = 0;     // held still before letting go
    drag.delete(e.pointerId);
    pinch = 0;
  }
  function onWheel(e) {
    if (!steerable()) return;
    e.preventDefault();
    const pinching = e.ctrlKey ? 5 : 1;                        // trackpad pinches arrive as small ctrl+wheel steps
    zoomBy(Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 24 : e.deltaMode ? 400 : 1) * pinching, -240, 240) * 0.0022), e.clientX, e.clientY);
  }
  function onDouble(e) { if (steerable() && !pick(e.clientX, e.clientY)) resetView(); }
  const onMenu = (e) => { if (steerable()) e.preventDefault(); };

  // ---------- public API ----------

  function setState(next) {
    if (dead) return;
    const s = normalise(next);
    if (shot?.holds) { queued = s; return; }                   // do not give the ending away
    state = s;
    if (!lost) reflect(!looping());
    refresh();
  }

  function setMode(next) {
    if (dead) return;
    const m = next in FPS_CAP ? next : 'bridge';
    if (shot && !shot.keeps) { queuedMode = m; return; }
    if (m === mode) return;
    const near = mode !== 'bridge' && m !== 'bridge';
    mode = m;
    focusAt = null;
    startBlend(near ? 1.2 : 2.2, !near);
    level();
    refresh();
  }

  function setSafeArea(area) {
    if (dead) return;
    const box = area && typeof area === 'object' ? area : {};
    let changed = false;
    for (const k in insetTo) {
      const v = Number.isFinite(box[k]) ? Math.max(0, box[k]) : 0;
      changed = changed || v !== insetTo[k];
      insetTo[k] = v;
    }
    if (!changed) return;
    Object.assign(insetFrom, inset);
    insetK = 0;
    refresh();
  }

  function resetView() {
    if (dead || mode !== 'bridge' || (shot && !shot.keeps)) return;
    focusAt = null;
    startBlend(0.9);
    level();
    refresh();
  }

  function focusPlanet(index) {
    if (dead || mode !== 'bridge' || (shot && !shot.keeps)) return;
    const to = Number.isInteger(index) && index >= 0 && index < route.n ? index : null;
    if (to === focusAt) return;
    focusAt = to;
    startBlend(1.3);
    level();
    refresh();
  }

  function screenOf(index) {
    const p = Number.isInteger(index) && index >= 0 && index < route.n ? planets[index] : null;
    if (!p || W < 1 || !builtKey) return { x: 0, y: 0, r: 0, visible: false };
    const depth = -v1.copy(p.at).applyMatrix4(camera.matrixWorldInverse).z;
    v1.copy(p.at).project(camera);
    const x = (v1.x * 0.5 + 0.5) * W, y = (0.5 - v1.y * 0.5) * H, r = depth > 0.1 ? (camera.projectionMatrix.elements[5] * p.r * H) / 2 / depth : 0;
    return { x, y, r, visible: system.visible && depth > 0.1 && x > -r && x < W + r && y > -r && y < H + r };
  }

  function pick(clientX, clientY) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const box = canvas.getBoundingClientRect();
    let best = null, least = 1;
    for (let i = 0; i < route.n; i++) {
      const s = screenOf(i), off = Math.hypot(clientX - box.left - s.x, clientY - box.top - s.y) / Math.max(s.r * 1.35, 24);
      if (s.visible && off < least) { least = off; best = { kind: 'planet', index: i }; }
    }
    return best;
  }

  function resize() {
    if (dead) return;
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    if (w === W && h === H && Math.min(window.devicePixelRatio || 1, 2) === seenRatio) return;
    W = w; H = h; seenRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (W < 1 || H < 1) { sync(); return; }
    applyTier();
    fitDirty = true;
    if (!builtKey) return;
    if (looping()) { update(0); render(); }                    // no blank frame while the window is dragged
    refresh();
  }
  let seenRatio = 0;

  function start() {
    if (dead) return;
    running = true;
    resize();
    if (!builtKey && !lost) reflect(true);
    refresh();
  }

  function stop() {
    running = false;
    if (shot) endShot(false);
    sync();
  }

  function onLost(e) {
    e.preventDefault();
    lost = true;
    if (shot) endShot(false);
    sync();
  }
  function onRestored() {
    lost = false;
    builtKey = '';
    planets.forEach((p) => { p.baked = ''; });
    sharedBaked = false;
    holeTraced = 0;
    applyTier();
    reflect(true);
    refresh();
  }
  function onMotion() {
    if (reduceQuery.matches && shot) endShot(false);
    refresh();
  }

  const seen = new IntersectionObserver((entries) => { visible = entries[entries.length - 1].isIntersecting; sync(); });
  const sized = new ResizeObserver(resize);
  const oldTouch = canvas.style.touchAction;
  canvas.style.touchAction = 'none';
  const listeners = [[canvas, 'pointerdown', onDown], [canvas, 'pointermove', onMove], [canvas, 'pointerup', onUp], [canvas, 'pointercancel', onUp],
    [canvas, 'wheel', onWheel, { passive: false }], [canvas, 'dblclick', onDouble], [canvas, 'contextmenu', onMenu], [canvas, 'webglcontextlost', onLost], [canvas, 'webglcontextrestored', onRestored],
    [document, 'visibilitychange', refresh], [reduceQuery, 'change', onMotion]];
  listeners.forEach(([on, type, fn, options]) => on.addEventListener(type, fn, options));

  function destroy() {
    if (dead) return;
    stop();
    dead = true;
    seen.disconnect();
    sized.disconnect();
    listeners.forEach(([on, type, fn]) => on.removeEventListener(type, fn));
    canvas.style.touchAction = oldTouch;
    owned.forEach((thing) => thing.dispose());
    kept.forEach((thing) => { thing.dispose(); thing.image?.close?.(); });
    [...skies.keys()].forEach(dropSky);
    scene.clear();
    renderer.resetState();                                     // leave the context clean for a later createScene
    renderer.dispose();
  }

  const info = () => ({ quality: tier, fps: Math.round(fps), drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles });

  // ---------- warm-up ----------
  // Wait a moment for the models: from a local disk or a warm cache they are here before the first frame. If not,
  // the drawn versions start and the models take over when they arrive.
  await Promise.race([models, new Promise((done) => { setTimeout(done, 1500); })]);
  sceneReady = true;
  // Compile every shader, including those of shots not yet played, so that no shot stutters when it starts.
  W = Math.max(1, Math.round(canvas.clientWidth)); H = Math.max(1, Math.round(canvas.clientHeight));
  seenRatio = Math.min(window.devicePixelRatio || 1, 2);
  applyTier();
  renderer.setRenderTarget(composer.renderTarget2);
  try {                                                        // compile without blocking where the browser can
    if (gl.getExtension('KHR_parallel_shader_compile')) await renderer.compileAsync(scene, camera);
    else renderer.compile(scene, camera);
  } catch { /* it will compile on first use instead */ }
  renderer.setRenderTarget(null);
  applyCamera();
  render();
  renderer.info.reset();
  seen.observe(canvas);
  sized.observe(canvas);

  return { setState, setMode, setSafeArea, play, skip: () => { if (shot) { endShot(false); refresh(); } }, focusPlanet, resetView, pick, screenOf, setQuality, info, resize, start, stop, destroy };
}
