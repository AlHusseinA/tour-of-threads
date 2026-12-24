// Voyage map: a space voyage in which every solar system is a cycling grand tour. Planets are stages,
// the road between them is the race route, and the strip along the bottom is the roadbook profile.
//
// The backdrop and planet sprites are painted offscreen, only on resize or when the stages change.
// Each frame then draws: stars, corona, ridden road, trail, planets, ship, celebration.
// The canvas must be given a CSS width and height; its bitmap size is managed here.

const SPACE = '#0b0a1f', PANEL = '#15133a', INK = '#f4f1ff', WHITE = '#ffffff';
const YELLOW = '#ffd23f', GREEN = '#3ddc84', RED = '#ff4d6d', CYAN = '#4cc9f0', VIOLET = '#8f7bff';
const JERSEYS = [YELLOW, GREEN, RED, CYAN, VIOLET, INK];
const LANES = new Map([['work', YELLOW], ['career', RED], ['learning', GREEN], ['life', CYAN]]);
const TRAILS = new Map([['yellow', [YELLOW]], ['green', [GREEN]], ['polka', [RED, INK]],
  ['rainbow', [RED, YELLOW, GREEN, CYAN, VIOLET]]]);
const PARTY = { stage: [YELLOW, INK], tour: [YELLOW, INK, RED], level: [CYAN, VIOLET] };   // ring colours
const TYPES = ['sprint', 'hilly', 'mountain'];

// Star colour and two nebula tints per solar system, cycled by systemIndex.
const LOOKS = [[YELLOW, VIOLET, CYAN], [CYAN, RED, VIOLET], [RED, CYAN, GREEN], [GREEN, VIOLET, CYAN],
  [VIOLET, RED, CYAN], ['#ff9354', GREEN, VIOLET]];

const SEG = 40;              // route samples per leg
const FRAME_MS = 1000 / 30;  // ambient frame cap
const CELEBRATE_S = 2.4;
const TAU = Math.PI * 2;
const SOLID = [], TARGET_DASH = [12, 9];
const TOOTH = [-0.075, -0.03, 0.03, 0.075];   // chainring tooth corners, in radians

// ---------- helpers ----------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgba = (hex, alpha) => `rgba(${channels(hex).join()},${alpha})`;

function mix(a, b, t) {
  const to = channels(b);
  return '#' + channels(a).map((v, i) => Math.round(lerp(v, to[i], t)).toString(16).padStart(2, '0')).join('');
}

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

// Offscreen layer of w x h CSS px with its origin moved in by `origin`.
function makeLayer(w, h, scale = 1, origin = 0) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w * scale));
  c.height = Math.max(1, Math.ceil(h * scale));
  const g = c.getContext('2d');
  g.setTransform(scale, 0, 0, scale, origin * scale, origin * scale);
  return [c, g];
}

function rect(g, colour, x, y, w, h) {
  g.fillStyle = colour;
  g.fillRect(x, y, w, h);
}

function oval(g, colour, x, y, rx, ry = rx, tilt = 0) {
  g.fillStyle = colour;
  g.beginPath();
  g.ellipse(x, y, rx, ry, tilt, 0, TAU);
  g.fill();
}

function triangle(g, colour, x1, y1, x2, y2, x3, y3) {
  g.fillStyle = colour;
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.lineTo(x3, y3);
  g.fill();
}

// Stroke the current path, leaving no dash pattern behind.
function stroke(g, colour, width, dash = SOLID) {
  g.strokeStyle = colour;
  g.lineWidth = width;
  g.setLineDash(dash);
  g.stroke();
  if (dash !== SOLID) g.setLineDash(SOLID);
}

// Radial gradient from alternating stop, colour arguments; (fx, fy) is an optional bright spot.
function radial(g, x, y, r, stops, fx = x, fy = y) {
  const grad = g.createRadialGradient(fx, fy, 0, x, y, r);
  for (let i = 0; i < stops.length; i += 2) grad.addColorStop(stops[i], stops[i + 1]);
  return grad;
}

function chequer(g, x, y, cols, rows, size) {
  for (let i = 0; i < cols * rows; i++) {
    const col = i % cols, row = Math.floor(i / cols);
    rect(g, (col + row) % 2 ? SPACE : INK, x + col * size, y + row * size, size, size);
  }
}

// Soft round glow, drawn from one cached sprite per palette colour.
const glows = new Map();
function drawGlow(g, colour, x, y, r, alpha) {
  if (!glows.has(colour)) {
    const [c, s] = makeLayer(64, 64);
    oval(s, radial(s, 32, 32, 32, [0, rgba(colour, 0.9), 0.35, rgba(colour, 0.35), 1, rgba(colour, 0)]), 32, 32, 32);
    glows.set(colour, c);
  }
  g.globalAlpha = alpha;
  g.drawImage(glows.get(colour), x - r, y - r, r * 2, r * 2);
  g.globalAlpha = 1;
}

// ---------- state and layout ----------

// Turn whatever the caller sent into a complete, safe state.
function normalise(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(s.stages) && s.stages.length ? s.stages.slice(0, 12) : Array(6).fill(null);
  const stages = list.map((st) => {
    const { done, type, lane } = st || {};
    const terrain = TYPES.includes(type) ? type : done ? 'hilly' : null;
    return { done: !!done, type: terrain, lane: LANES.has(lane) ? lane : 'work' };
  });
  const won = stages.findIndex((st) => !st.done);
  const position = Number.isFinite(s.position) ? s.position : won < 0 ? stages.length : won;
  return {
    stages, position: clamp(position, 0, stages.length), focusing: !!s.focusing,
    systemIndex: Number.isFinite(s.systemIndex) ? Math.abs(Math.trunc(s.systemIndex)) : 0,
    trail: TRAILS.has(s.trail) ? s.trail : 'yellow',
  };
}

// Height (0..1) of the roadbook profile at u (0..1) along a stage.
function elevation(type, u, phase) {
  const env = Math.sin(Math.PI * u), peak = (at, w, h) => h * Math.max(0, 1 - Math.abs(u - at) / w);
  if (type === 'sprint') return 0.17 + 0.025 * Math.sin(u * 17 + phase) * env;
  if (type === 'mountain') {
    const climbs = Math.max(peak(0.24, 0.24, 0.42), peak(0.5, 0.2, 0.55), peak(0.76, 0.22, 0.8));
    return 0.16 + 0.04 * Math.sin(u * 40 + phase) * env + climbs;
  }
  return 0.16 + env * (0.17 + 0.13 * Math.sin(u * 15 + phase)) * (type ? 1 : 0.5);
}

const catmullRom = (a, b, c, d, t) =>
  0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

function buildLayout(W, H, s) {
  const rnd = seeded(s.systemIndex + 1), n = s.stages.length;
  const stripH = clamp(H * 0.2, 34, 70), mapH = H - stripH, midY = mapH * 0.53;
  const starR = clamp(Math.min(mapH * 0.34, W * 0.15), 22, 130);
  const gateX = starR * 1.42 + clamp(W * 0.028, 13, 34);

  // Size the planets by the room between them, then leave space for the finish ring.
  const base = clamp(Math.min(((W - gateX) / (n + 0.4)) * 0.46, mapH * 0.125), 7, 40);
  const ship = clamp(base * 0.62, 8.5, 18), gap = (W - gateX - base * 1.95 - 4) / n;
  const amp = Math.max(6, mapH / 2 - base * 1.2 - ship * 1.7 - 5);
  const side = rnd() < 0.5 ? -1 : 1;
  const planets = s.stages.map((stage, i) => ({
    stage, last: i === n - 1, seed: s.systemIndex * 31 + i,
    x: gateX + gap * (i + 1) + (i === n - 1 ? 0 : (rnd() - 0.5) * gap * 0.22),
    y: midY + side * (i % 2 ? -1 : 1) * amp * lerp(0.6, 1, rnd()),
    r: base * lerp(0.84, 1.14, rnd()), tint: JERSEYS[Math.floor(rnd() * 5)],
    spin: lerp(2, 5, rnd()), phase: rnd() * TAU,
  }));

  // Route: a smooth curve through gate and planets with a small seeded weave on each leg, resampled
  // so that equal steps in position are equal distances along the road. (px, py) is the profile.
  const knots = [{ x: gateX - gap, y: midY }, { x: gateX, y: midY }, ...planets];
  knots.push({ x: W + gap, y: knots[n + 1].y });
  const [xs, ys, px, py] = [0, 0, 0, 0].map(() => new Float32Array(n * SEG + 1));
  const fine = 160, [fx, fy, fd] = [0, 0, 0].map(() => new Float32Array(fine + 1));
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = knots.slice(i, i + 4), len = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const weave = (Math.min(11, len * 0.065, gap * 0.13) * (rnd() < 0.5 ? -1 : 1)) / len, turns = rnd() < 0.5 ? 2 : 3;
    for (let k = 0; k <= fine; k++) {
      const t = k / fine, w = weave * Math.sin(t * turns * TAU) * Math.sin(Math.PI * t);
      fx[k] = catmullRom(p0.x, p1.x, p2.x, p3.x, t) - (p2.y - p1.y) * w;
      fy[k] = catmullRom(p0.y, p1.y, p2.y, p3.y, t) + (p2.x - p1.x) * w;
      fd[k] = k ? fd[k - 1] + Math.hypot(fx[k] - fx[k - 1], fy[k] - fy[k - 1]) : 0;
    }
    const phase = rnd() * TAU;
    for (let k = 0, j = 0; k <= SEG; k++) {
      const u = k / SEG, want = u * fd[fine], at = i * SEG + k;
      while (j < fine - 1 && fd[j + 1] < want) j++;
      const f = clamp((want - fd[j]) / (fd[j + 1] - fd[j] || 1), 0, 1);
      xs[at] = lerp(fx[j], fx[j + 1], f);
      ys[at] = lerp(fy[j], fy[j + 1], f);
      px[at] = lerp(p1.x, p2.x, u);
      py[at] = H - 5 - elevation(p2.stage.type, u, phase) * (stripH - 12);
    }
  }
  return { W, H, n, stripH, mapH, midY, starX: starR * 0.2, starR, gateX, base, ship, planets, xs, ys, px, py,
    road: clamp(base * 0.36, 5, 11) };
}

// Value of a sampled curve at a fractional index.
function sample(a, at) {
  const i = Math.min(Math.floor(at), a.length - 2);
  return lerp(a[i], a[i + 1], at - i);
}

// Start a path along samples a..b (fractional indices allowed) of a curve.
function trace(g, xs, ys, a, b) {
  g.beginPath();
  g.moveTo(sample(xs, a), sample(ys, a));
  for (let i = Math.ceil(a); i <= b; i++) g.lineTo(xs[i], ys[i]);
  g.lineTo(sample(xs, b), sample(ys, b));
}

function fillProfile(g, L, colour, a, b) {
  trace(g, L.px, L.py, a, b);
  g.lineTo(sample(L.px, b), L.H);
  g.lineTo(sample(L.px, a), L.H);
  g.fillStyle = colour;
  g.fill();
}

// ---------- backdrop (offscreen) ----------

function paintSpace(g, L, [star, ...tints], systemIndex) {
  const { W, H, mapH, starX: x, midY: y, starR: r } = L, rnd = seeded(systemIndex + 101);
  rect(g, SPACE, 0, 0, W, H);

  // Nebula: a drifting band of overlapping soft clouds in the two system tints.
  g.globalCompositeOperation = 'lighter';
  const slope = (rnd() - 0.5) * 0.7, cloud = Math.min(mapH, W * 0.5);
  for (let i = 0; i < 20; i++) {
    const u = rnd(), cr = cloud * lerp(0.3, 0.85, rnd());
    const cx = W * lerp(0.1, 1.05, u), cy = mapH * (0.5 + slope * (u - 0.5) + (rnd() - 0.5) * 0.75);
    const c = tints[u + (rnd() - 0.5) * 0.5 > 0.5 ? 1 : 0], a = lerp(0.05, 0.15, rnd());
    oval(g, radial(g, cx, cy, cr, [0, rgba(c, a), 0.5, rgba(c, a * 0.4), 1, rgba(c, 0)]), cx, cy, cr);
  }
  g.globalCompositeOperation = 'source-over';

  // Fixed star field: dense and faint, with a few tinted bright ones.
  for (let i = clamp((W * mapH) / 900, 90, 620); i > 0; i--) {
    const bright = rnd() > 0.94, tint = mix(JERSEYS[Math.floor(rnd() * 6)], INK, 0.5);
    g.globalAlpha = bright ? 0.95 : lerp(0.2, 0.7, rnd());
    oval(g, bright ? tint : INK, rnd() * W, rnd() * mapH, bright ? 1.3 : lerp(0.35, 0.85, rnd()));
  }
  g.globalAlpha = 1;

  // Orbits, dotted like chain links.
  const squash = clamp((mapH / W) * 1.7, 0.4, 1);
  for (const p of L.planets) {
    const a = Math.hypot(p.x - x, (p.y - y) / squash);
    g.beginPath();
    g.ellipse(x, y, a, a * squash, 0, -Math.PI / 2, Math.PI / 2);
    stroke(g, rgba(INK, 0.17), 1, [1.5, 5]);
  }

  // The star itself; its chainring corona turns, so that is drawn per frame.
  oval(g, radial(g, x, y, r * 3, [0, rgba(star, 0.6), 0.4, rgba(star, 0.24), 1, rgba(star, 0)]), x, y, r * 3);
  oval(g, radial(g, x, y, r, [0, WHITE, 0.4, mix(star, WHITE, 0.55), 0.85, star, 1, mix(star, RED, 0.25)]), x, y, r);
}

function paintRoad(g, L) {
  g.lineJoin = g.lineCap = 'round';
  trace(g, L.xs, L.ys, 0, L.n * SEG);
  stroke(g, rgba(SPACE, 0.55), L.road + 5);
  stroke(g, rgba(INK, 0.42), L.road + 1.5);
  stroke(g, '#29245c', L.road);
  g.lineCap = 'butt';
  stroke(g, rgba(INK, 0.6), 1.2, [5, 6]);

  // Start gate: an arch across the road beside the star.
  const w = L.ship * 1.25, h = L.ship * 2, x = L.gateX, y = L.midY, c = w / 4;
  rect(g, INK, x - w, y - h, 2, h + L.road);
  rect(g, INK, x + w - 2, y - h, 2, h + L.road);
  rect(g, YELLOW, x - w, y - h - 2 * c - 2, w * 2, 2);
  chequer(g, x - w, y - h - 2 * c, 8, 2, c);
}

function paintProfile(g, L) {
  const { W, H, n, px, py } = L, top = H - L.stripH, flat = py[0], endX = px[n * SEG];
  rect(g, PANEL, 0, top, W, L.stripH);
  rect(g, rgba(INK, 0.2), 0, top, W, 1);
  rect(g, rgba(VIOLET, 0.16), 0, flat, px[0], H - flat);      // neutral ground before and after the race
  rect(g, rgba(VIOLET, 0.16), endX, flat, W - endX, H - flat);
  L.planets.forEach(({ stage }, i) => {
    const a = i * SEG, b = a + SEG, lane = LANES.get(stage.lane), grad = g.createLinearGradient(0, top + 6, 0, H);
    grad.addColorStop(0, stage.done ? lane : rgba(VIOLET, 0.55));
    grad.addColorStop(1, stage.done ? rgba(lane, 0.25) : rgba(VIOLET, 0.12));
    fillProfile(g, L, grad, a, b);
    trace(g, px, py, a, b);                                    // dotted where the terrain is unknown
    stroke(g, stage.done ? mix(lane, WHITE, 0.45) : rgba(INK, 0.5), 1.5, stage.type ? SOLID : [2, 3]);
    rect(g, rgba(INK, 0.28), px[b] - 0.5, top + 5, 1, L.stripH - 5);
  });
  const size = clamp(L.stripH / 14, 2.5, 4);
  chequer(g, endX - size, top + 1, 2, Math.ceil(L.stripH / size), size);
}

// ---------- planets (sprites) ----------

// Surface that repeats every 4r: straight bands, rolling bands or polka craters.
function paintSurface(g, type, r, lit, [colour, light, dark], rnd) {
  const period = r * 4, wave = type === 'sprint' ? 0 : r * 0.13;
  rect(g, colour, 0, 0, period, r * 2);
  for (let i = 0; type === 'mountain' && i < 15; i++) {
    const x = rnd() * period, y = rnd() * r * 2, size = r * lerp(0.12, 0.3, rnd());
    for (const wrap of [-period, 0, period]) oval(g, i % 3 ? dark : light, x + wrap, y, size);
  }
  g.globalAlpha = lit ? 0.85 : 0.5;
  for (let i = 0; type !== 'mountain' && i < 5; i++) {
    const y = r * (0.2 + i * 0.4), phase = rnd() * TAU;
    g.beginPath();
    for (let k = 0; k <= 48; k++) g.lineTo((k / 48) * period, y + wave * Math.sin((k / 16) * TAU + phase));
    stroke(g, i % 2 ? light : dark, r * lerp(0.09, 0.22, rnd()));
  }
}

// Snow-capped peaks or round hills standing on the planet's rim.
function paintRelief(g, peaks, r, colour, snow, rnd) {
  const count = peaks ? 11 : 9;
  for (let i = 0; i < count; i++) {
    const h = r * lerp(0.24, 0.4, rnd()), tip = -r - h, w = r * 0.25, drop = h + r * 0.06;
    g.save();
    g.rotate((i / count) * TAU + 0.2);
    if (peaks) {
      triangle(g, colour, -w, tip + drop, 0, tip, w, tip + drop);
      triangle(g, snow, -w * 0.42, tip + drop * 0.42, 0, tip, w * 0.42, tip + drop * 0.42);
    } else {
      oval(g, colour, 0, -r * 0.97, r * 0.3, r * 0.15);
    }
    g.restore();
  }
}

// Half a tilted ring, starting at angle `from`. The finish planet's is chequered.
function paintRing(g, r, from, finish, colour) {
  const c = clamp(r * 0.17, 2.4, 5);
  const band = (radius, width, paint, dash, offset = 0) => {
    g.beginPath();
    g.ellipse(0, 0, radius, radius * 0.3, -0.32, from, from + Math.PI);
    g.lineDashOffset = offset;
    stroke(g, paint, width, dash);
  };
  if (!finish) return band(r * 1.55, Math.max(1.6, r * 0.12), colour);
  band(r * 1.62, c * 2 + 1.6, SPACE);
  band(r * 1.62 + c / 2, c, INK, [c, c]);
  band(r * 1.62 - c / 2, c, INK, [c, c], c);
}

// Each planet has three sprites: under (halo, rim relief, back of ring), tex (scrolling surface)
// and over (shading, front of ring, stage number).
function paintPlanet(p, index, dpr) {
  const { r, stage, last } = p, { done: lit, type } = stage, rnd = seeded(p.seed);
  const colour = lit ? LANES.get(stage.lane) : mix(p.tint, '#3a3480', 0.68);
  const light = mix(colour, WHITE, lit ? 0.5 : 0.18), dark = mix(colour, SPACE, lit ? 0.42 : 0.5);
  const half = r * 2.05 + 9, ringed = last || (lit && type === 'sprint');
  const [tex, t] = makeLayer(r * 4, r * 2, dpr);
  const [under, u] = makeLayer(half * 2, half * 2, dpr, half), [over, o] = makeLayer(half * 2, half * 2, dpr, half);

  paintSurface(t, type, r, lit, [colour, light, dark], rnd);
  if (lit) oval(u, radial(u, 0, 0, half, [0, rgba(colour, 0.7), 0.5, rgba(colour, 0.34), 1, rgba(colour, 0)]), 0, 0, half);
  if (type === 'mountain' || type === 'hilly') paintRelief(u, type === 'mountain', r, colour, lit ? INK : light, rnd);
  const gloss = [0, rgba(WHITE, lit ? 0.42 : 0.12), 0.45, rgba(SPACE, 0), 1, rgba(SPACE, 0.78)];
  oval(o, radial(o, 0, 0, r * 1.02, gloss, -r * 0.4, -r * 0.35), 0, 0, r + 0.5);
  stroke(o, lit ? light : rgba(INK, 0.5), 1.3, lit ? SOLID : [3, 3]);
  if (ringed) paintRing(u, r, Math.PI, last, light);
  if (ringed) paintRing(o, r, 0, last, light);

  const bib = clamp(r * 0.36, 6.5, 9);                         // stage number, like a race bib
  oval(o, lit ? colour : PANEL, r * 0.8, r * 0.86, bib);
  stroke(o, lit ? SPACE : rgba(INK, 0.6), 1.2);
  o.fillStyle = lit ? SPACE : INK;
  o.font = `700 ${Math.round(bib * 1.4)}px system-ui, sans-serif`;
  o.textAlign = 'center';
  o.textBaseline = 'middle';
  o.fillText(String(index + 1), r * 0.8, r * 0.86 + 0.5);
  return { ...p, under, tex, over, half, colour };
}

function drawPlanet(g, p, time) {
  const { x, r, half } = p, y = p.y + Math.sin(time * 0.8 + p.phase) * 1.3, period = r * 4;
  const left = x - r - ((time * p.spin) % period);
  g.drawImage(p.under, x - half, y - half, half * 2, half * 2);
  g.save();
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.clip();
  g.drawImage(p.tex, left, y - r, period, r * 2);
  if (left + period < x + r) g.drawImage(p.tex, left + period, y - r, period, r * 2);
  g.restore();
  g.drawImage(p.over, x - half, y - half, half * 2, half * 2);
}

// ---------- ship ----------

// A little space bike: teardrop hull on two spoked wheels. `size` is roughly half its length.
let hull = null;   // built on first use, so importing this module needs no browser

function drawShip(g, x, y, size, angle, time, focusing, flame) {
  hull = hull || new Path2D('M1.2-.05C.8-.85-.3-.95-.95-.35Q-1.02-.05-.8 .12Q.3 .32 1.2-.05Z');
  const reach = (focusing ? 1.7 : 0.9) * (0.85 + 0.15 * Math.sin(time * 23)), roll = time * (focusing ? 9 : 2);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(size, size);
  triangle(g, flame, -0.8, -0.6, -0.8 - reach, -0.2, -0.8, 0.1);              // exhaust and its hot core
  triangle(g, WHITE, -0.8, -0.4, -0.8 - reach / 2, -0.2, -0.8, 0);
  triangle(g, RED, -0.8, -0.45, -1.12, -1.05, -0.3, -0.62);                   // tail fin
  g.strokeStyle = SPACE;
  g.lineWidth = 0.13;
  g.stroke(hull);
  g.fillStyle = YELLOW;
  g.fill(hull);
  oval(g, PANEL, 0.38, -0.36, 0.36, 0.2, 0.38);                               // visor and its glint
  oval(g, CYAN, 0.44, -0.4, 0.2, 0.08, 0.38);
  for (let wx = -0.6; wx < 1; wx += 1.22) {
    oval(g, INK, wx, 0.38, 0.42);
    stroke(g, SPACE, 0.08);
    oval(g, SPACE, wx, 0.38, 0.29);
    g.beginPath();
    for (let a = roll; a < roll + 3; a += Math.PI / 3) {                      // spokes
      g.moveTo(wx - Math.cos(a) * 0.34, 0.38 - Math.sin(a) * 0.34);
      g.lineTo(wx + Math.cos(a) * 0.34, 0.38 + Math.sin(a) * 0.34);
    }
    stroke(g, INK, 0.06);
  }
  g.restore();
}

// ---------- the map ----------

export function createVoyageMap(canvas) {
  const ctx = canvas.getContext('2d');
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
  let W = 0, H = 0, dpr = 0, state = null, stagesKey = '';
  let L = null, look = LOOKS[0], planets = [], backdrop = null;
  let running = false, visible = true, raf = 0, last = 0, time = 0, revertTimer = 0;
  let shipPos = 0, jump = 0, party = null;
  const spot = { x: 0, y: 0, angle: 0, roadX: 0, roadY: 0 };   // where the ship is; reused every frame
  const drifters = Array.from({ length: 34 }, () => ({ x: 0, y: 0, depth: 0, phase: 0 }));
  const particles = Array.from({ length: 120 }, () => (
    { on: false, x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, size: 2, colour: INK, spin: 0 }));

  const looping = () => running && visible && !document.hidden && !reduceQuery.matches && L !== null;

  // Match the bitmap to the CSS box; true if it changed.
  function measure() {
    const box = canvas.getBoundingClientRect(), ratio = clamp(window.devicePixelRatio || 1, 1, 2);
    const w = Math.round(box.width), h = Math.round(box.height);
    if (w === W && h === H && ratio === dpr) return false;
    W = w; H = h; dpr = ratio;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    return true;
  }

  // Repaint everything that does not move.
  function rebuild() {
    L = null;
    if (W < 1 || H < 1) return;
    L = buildLayout(W, H, state);
    look = LOOKS[state.systemIndex % LOOKS.length];
    const [layer, g] = makeLayer(W, H, dpr), rnd = seeded(state.systemIndex + 501);
    backdrop = layer;
    paintSpace(g, L, look, state.systemIndex);
    paintRoad(g, L);
    paintProfile(g, L);
    planets = L.planets.map((p, i) => paintPlanet(p, i, dpr));
    for (const d of drifters) {
      d.x = rnd() * W; d.y = rnd() * L.mapH; d.depth = lerp(0.3, 1, rnd()); d.phase = rnd() * TAU;
    }
  }

  // Put `spot` at a route position. The ship lifts off the road to hover above a planet.
  function placeShip(position) {
    const at = position * SEG, a = Math.max(0, at - 1), b = Math.min(L.n * SEG, at + 1);
    spot.roadX = spot.x = sample(L.xs, at);
    spot.roadY = sample(L.ys, at);
    let lift = L.ship * 0.5, near = 0;
    for (const p of planets) {
      const t = clamp(1.35 - Math.hypot(p.x - spot.x, p.y - spot.roadY) / (p.r * 2.1), 0, 1);
      if (t <= near) continue;
      near = t;
      lift = lerp(L.ship * 0.5, p.r * 1.12 + L.ship * 0.85, t * t * (3 - 2 * t));
    }
    const slope = Math.atan2(sample(L.ys, b) - sample(L.ys, a), sample(L.xs, b) - sample(L.xs, a));
    spot.angle = clamp(slope, -1.05, 1.05) * (1 - near);
    spot.y = spot.roadY - lift + Math.sin(time * 1.7) * 0.9;
  }

  // Near stars drift past the fixed ones for parallax, and twinkle.
  function drawDrifters() {
    for (const d of drifters) {
      const x = (((d.x - time * 3.2 * d.depth) % W) + W) % W, size = d.depth * 1.9;
      ctx.globalAlpha = d.depth * (0.55 + 0.4 * Math.sin(time * 1.6 + d.phase));
      rect(ctx, INK, x - size / 2, d.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
  }

  // The star's corona is a chainring that turns slowly.
  function drawChainring() {
    const { starX: x, midY: y, starR: r } = L, teeth = 26, turn = time * (state.focusing ? 0.16 : 0.06);
    ctx.beginPath();
    for (let i = 0; i < teeth * 4; i++) {                      // four corners per tooth
      const k = i % 4, a = turn + (Math.floor(i / 4) / teeth) * TAU + TOOTH[k], d = r * (k % 3 ? 1.19 : 1.09);
      if (k) ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
      else ctx.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    }
    ctx.fillStyle = look[0];
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r * 1.09, 0, TAU);
    stroke(ctx, look[0], Math.max(1.5, r * 0.035));
  }

  // Legs already ridden take the colour of the stage winner's lane.
  function drawRidden(colours) {
    ctx.lineCap = 'round';
    for (let i = 0; i < shipPos; i++) {
      const { stage, colour } = planets[i], paint = stage.done && shipPos >= i + 1 ? colour : colours[0];
      trace(ctx, L.xs, L.ys, i * SEG, Math.min(shipPos, i + 1) * SEG);
      ctx.globalAlpha = 0.28;
      stroke(ctx, paint, L.road + 5);
      ctx.globalAlpha = 1;
      stroke(ctx, paint, Math.max(2.5, L.road * 0.55));
    }
    ctx.lineCap = 'butt';
  }

  // Shimmering trail behind the ship: one line, polka blocks, or parallel rainbow stripes.
  function drawTrail(colours) {
    const focus = state.focusing, reach = Math.min(W * 0.2, 190) * (focus ? 1 : 0.65);
    const lines = colours.length > 2 ? colours.length : 1;
    let x = spot.roadX, y = spot.roadY, dist = 0;
    for (let at = shipPos * SEG; at > 0 && dist < reach;) {
      at = Math.max(0, at - 0.5);
      const nx = sample(L.xs, at), ny = sample(L.ys, at), dx = nx - x, dy = ny - y;
      const len = Math.hypot(dx, dy) || 0.001, fade = 1 - dist / reach, over = 0.4 / len;
      const width = (L.road * (focus ? 1.35 : 1) * lerp(0.45, 1, fade)) / (lines > 1 ? 3.4 : 1);
      ctx.globalAlpha = fade * (0.78 + 0.22 * Math.sin(dist * 0.16 + time * 7)) * (focus ? 1 : 0.85);
      for (let k = 0; k < lines; k++) {
        const off = ((k - (lines - 1) / 2) * width) / len;
        ctx.beginPath();
        ctx.moveTo(x - dy * off, y + dx * off);
        ctx.lineTo(nx + dx * over - dy * off, ny + dy * over + dx * off);
        stroke(ctx, colours[lines > 1 ? k : Math.floor(dist / 7) % colours.length], width + 0.3);
      }
      dist += len;
      x = nx; y = ny;
    }
    ctx.globalAlpha = 1;
  }

  // Dashed ring around the planet being ridden towards.
  function drawTarget() {
    const p = planets[Math.floor(shipPos)], pulse = 0.5 + 0.5 * Math.sin(time * 2.4);
    if (!p) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 1.32 + pulse * 1.5, time * 0.25, time * 0.25 + TAU);
    ctx.globalAlpha = 0.6 + 0.4 * pulse;
    stroke(ctx, YELLOW, 1.6, TARGET_DASH);
    ctx.globalAlpha = 1;
  }

  // Progress on the roadbook strip: the ridden part of this stage and a marker.
  function drawProgress(colours) {
    const at = shipPos * SEG, leg = Math.floor(shipPos), x = sample(L.px, at), y = sample(L.py, at);
    ctx.globalAlpha = 0.75;
    if (leg < L.n && !planets[leg].stage.done) fillProfile(ctx, L, colours[0], leg * SEG, at);
    ctx.globalAlpha = 1;
    rect(ctx, INK, x - 0.75, y, 1.5, H - y);
    oval(ctx, SPACE, x, y, 5);
    oval(ctx, YELLOW, x, y, 3.5);
  }

  // ---------- celebrations ----------

  // Launch the particle pool: from the ship, or (for a tour, every other one) falling from the top.
  function launch(kind, count) {
    const speed = clamp(L.mapH * 1.1, 130, 380), colours = kind === 'level' ? [CYAN, VIOLET, INK] : JERSEYS;
    particles.forEach((p, i) => {
      const a = Math.random() * TAU, v = speed * lerp(0.25, 1, Math.random()), falls = kind === 'tour' && i % 2 > 0;
      p.on = i < count;
      p.x = falls ? Math.random() * W : party.x;
      p.y = falls ? -4 : party.y;
      p.vx = Math.cos(a) * v * (falls ? 0.3 : 1);
      p.vy = falls ? H * lerp(0.35, 0.8, Math.random()) : Math.sin(a) * v;
      p.age = 0;
      p.life = lerp(1.2, CELEBRATE_S - 0.1, Math.random());
      p.size = lerp(2.5, 5.5, Math.random());
      p.spin = lerp(4, 12, Math.random());
      p.colour = colours[i % colours.length];
    });
  }

  function stepParty(dt) {
    const drag = Math.exp(-dt * 1.3);
    party.age += dt;
    for (const p of particles) {
      p.age += dt;
      if (p.age >= p.life) p.on = false;
      p.vx *= drag;
      p.vy = p.vy * drag + 26 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  function drawParty() {
    const { kind, x, y, age } = party, t = clamp(age / CELEBRATE_S, 0, 1);
    const colours = PARTY[kind], reach = L.mapH * (kind === 'tour' ? 0.95 : 0.5);
    ctx.globalAlpha = 0.26 * Math.max(0, 1 - age / 0.4);       // one soft flash, never a strobe
    rect(ctx, colours[0], 0, 0, W, H);
    drawGlow(ctx, colours[0], x, y, L.base * (2.4 + 4 * t), 0.8 * (1 - t));
    for (let i = 0; i < colours.length; i++) {                 // shock rings
      const left = 1 - clamp(t * 1.7 - i * 0.16, 0, 1);
      if (left === 1) continue;
      ctx.globalAlpha = left;
      ctx.beginPath();
      ctx.arc(x, y, L.base + (1 - left ** 3) * reach, 0, TAU);
      stroke(ctx, colours[i], 4 * left + 1);
    }
    for (const p of particles) {                               // confetti, flipping as it flies
      if (!p.on) continue;
      const w = p.size * (0.25 + 0.75 * Math.abs(Math.cos(p.age * p.spin)));
      ctx.globalAlpha = Math.min(1, (1 - p.age / p.life) * 2);
      rect(ctx, p.colour, p.x - w / 2, p.y - p.size / 2, w, p.size);
    }
    ctx.globalAlpha = 1;
  }

  // Arriving in a new system: streaks of light rush past as it fades in. `jump` runs from 1 to 0.
  function drawJump() {
    const far = Math.hypot(W, H) / 2;
    ctx.globalAlpha = jump * jump;
    rect(ctx, SPACE, 0, 0, W, H);
    ctx.beginPath();
    for (const d of drifters) {
      const near = far * (1.1 - jump) * d.depth, end = near + far * 0.45 * jump;
      ctx.moveTo(W / 2 + Math.cos(d.phase) * near, H / 2 + Math.sin(d.phase) * near);
      ctx.lineTo(W / 2 + Math.cos(d.phase) * end, H / 2 + Math.sin(d.phase) * end);
    }
    ctx.globalAlpha = jump;
    stroke(ctx, look[0], 2);
    ctx.globalAlpha = 1;
  }

  // ---------- frame and loop ----------

  function draw() {
    if (!L) return;
    const colours = TRAILS.get(state.trail), focus = state.focusing;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(backdrop, 0, 0, backdrop.width / dpr, backdrop.height / dpr);
    drawDrifters();
    drawChainring();
    placeShip(shipPos);
    drawRidden(colours);
    drawTrail(colours);
    drawTarget();
    for (const p of planets) drawPlanet(ctx, p, time);
    drawProgress(colours);
    const pulse = focus ? 0.85 + 0.15 * Math.sin(time * 6) : 0.5;
    drawGlow(ctx, colours[0], spot.x - L.ship * 0.6, spot.y, L.ship * (focus ? 3.6 : 2.3), pulse);
    drawShip(ctx, spot.x, spot.y, L.ship, spot.angle, time, focus, colours[0]);
    if (party) drawParty();
    if (jump > 0) drawJump();
  }

  // A complete frame with nothing in transit.
  function drawStill() {
    shipPos = state.position;
    jump = 0;
    draw();
  }

  function tick(now) {
    raf = looping() ? requestAnimationFrame(tick) : 0;
    if (!raf || now - last < FRAME_MS - 4) return;
    const dt = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    time += dt;
    shipPos = lerp(shipPos, state.position, 1 - Math.exp(-dt * 2.8));
    if (Math.abs(shipPos - state.position) < 0.0015) shipPos = state.position;
    jump = Math.max(0, jump - dt / 0.9);
    if (party) stepParty(dt);
    if (party && party.age >= CELEBRATE_S) party = null;
    draw();
  }

  // Start or halt the loop to match what is wanted now. A halted loop costs nothing.
  function sync() {
    if (!looping()) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  }

  function redraw() {
    if (looping()) draw(); else drawStill();
    sync();
  }

  function resize() {
    if (!state || !measure()) return;
    rebuild();
    redraw();
  }

  function setState(next) {
    const s = normalise(next), old = state;
    const key = s.systemIndex + s.stages.map((st) => `|${st.done}${st.type}${st.lane}`).join('');
    state = s;
    if (measure() || key !== stagesKey) rebuild();
    stagesKey = key;
    if (!old || old.systemIndex !== s.systemIndex) {
      shipPos = s.position;
      jump = old ? 1 : 0;
    }
    redraw();
  }

  function celebrate(kind) {
    if (!state) setState(null);
    if (!L) return;
    clearTimeout(revertTimer);
    placeShip(state.position);   // where the ship is heading, in case it is still riding there
    party = { kind: Object.hasOwn(PARTY, kind) ? kind : 'stage', x: spot.x, y: spot.y, age: 0 };
    launch(party.kind, party.kind === 'tour' ? 120 : 70);
    if (looping()) return;
    for (let i = 0; i < 12; i++) stepParty(0.05);   // no loop: show one mid-burst frame, then settle back
    drawStill();
    revertTimer = setTimeout(() => { party = null; redraw(); }, CELEBRATE_S * 1000);
  }

  function start() {
    running = true;
    if (!state) setState(null);
    sync();
  }

  function stop() {
    running = false;
    sync();
  }

  function onMotionChange() {
    if (reduceQuery.matches) party = null;
    if (state) redraw();
  }

  const seen = new IntersectionObserver((entries) => { visible = entries[entries.length - 1].isIntersecting; sync(); });
  const sized = new ResizeObserver(resize);
  seen.observe(canvas);
  sized.observe(canvas);
  document.addEventListener('visibilitychange', sync);
  reduceQuery.addEventListener('change', onMotionChange);

  function destroy() {
    stop();
    clearTimeout(revertTimer);
    seen.disconnect();
    sized.disconnect();
    document.removeEventListener('visibilitychange', sync);
    reduceQuery.removeEventListener('change', onMotionChange);
    planets = [];
    L = backdrop = null;
  }

  return { setState, celebrate, resize, start, stop, destroy };
}

// ---------- app icon ----------

export function drawAppIcon(size = 256) {
  const px = Math.round(clamp(Number.isFinite(size) ? size : 256, 16, 512)), rnd = seeded(7);
  const [canvas, g] = makeLayer(256, 256, px / 256);
  g.beginPath();
  g.roundRect(0, 0, 256, 256, 56);
  g.clip();
  rect(g, PANEL, 0, 0, 256, 256);
  for (let r = 220; r > 40; r -= 36) {   // stepped nebula: flat bands keep the PNG small
    oval(g, rgba(VIOLET, 0.17), 40, 236, r);
    oval(g, rgba(CYAN, 0.09), 236, 16, r * 0.8);
  }
  for (let i = 0; i < 26; i++) oval(g, INK, rnd() * 256, rnd() * 256, lerp(0.8, 2.4, rnd()));

  // Road ring round a polka-red planet: back half, planet, front half.
  const ring = (from) => {
    for (const [width, colour, dash] of [[34, SPACE], [28, INK], [22, '#3a3480'], [5, YELLOW, [15, 12]]]) {
      g.beginPath();
      g.ellipse(128, 142, 104, 36, -0.36, from, from + Math.PI);
      stroke(g, colour, width, dash);
    }
  };
  ring(Math.PI);
  g.save();
  oval(g, RED, 128, 142, 66);
  g.clip();
  for (let i = 0; i < 25; i++) {
    const row = Math.floor(i / 5);
    oval(g, mix(RED, WHITE, 0.75), 66 + (i % 5) * 34 + (row % 2) * 17, 82 + row * 30, 7.5);
  }
  const gloss = [0, rgba(WHITE, 0.4), 0.45, rgba(SPACE, 0), 1, rgba(SPACE, 0.7)];
  oval(g, radial(g, 128, 142, 68, gloss, 100, 112), 128, 142, 67);
  g.restore();
  ring(0);
  drawShip(g, 168, 68, 40, -0.36, 0.3, true, CYAN);
  return canvas.toDataURL('image/png');
}
