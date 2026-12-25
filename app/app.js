// app.js — screens and wiring. Rules live in core.js; this file shows state, calls rules and directs the film moments.
// The 3D scene (scene3d.js) is optional: if WebGL or the 3D library is unavailable, the 2D map (visuals.js) takes over.
import * as core from './core.js';
import { createStore } from './store.js';
import { createAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'tot.v1.session';
const INTRO_KEY = 'tot.v1.intro';
const MIN_SESSION = 20, MAX_SESSION = 240;   // minutes
const LANE_COLOUR = { work: 'var(--yellow)', career: 'var(--red)', learning: 'var(--green)', life: 'var(--cyan)' };
const SIZE_NAME = { S: 'S · a sitting or two', M: 'M · a few days', L: 'L · weeks' };
const STAGE_NAME = { sprint: 'Sprint stage', hilly: 'Hilly stage', mountain: 'Mountain stage' };
const AMB_NAME = { off: 'Sound: off', brown: 'Deep-space hum', pink: 'Pink noise', white: 'White noise', bach: 'Bach: Prelude in C', score: 'Soft drift', rain: 'Rain on the visor', engine: 'Ion engine', wind: 'Solar wind' };
// Which sound goes with which moment of a shot. The scene calls these cue names as the picture reaches them.
const CUE_SOUND = { 'intro:start': 'whoosh', 'intro:reveal': 'reveal', 'launch:3': 'count', 'launch:2': 'count', 'launch:1': 'count', 'launch:ignite': 'ignite',
  'arrive:approach': 'riser', 'arrive:flare': 'impact', 'arrive:burst': 'stage', 'jump:charge': 'riser', 'jump:tunnel': 'warp', 'jump:exit': 'boom', 'level:burst': 'level', 'golive:beam': 'beam' };

// Small DOM builder. Text always goes in as text, never as markup.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'tip') el.dataset.tip = v;                // hover text: every button says what it does
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

const audio = createAudio();
let scene = null;             // the 3D scene, when available
let map = null;               // the 2D map, used when the 3D scene is not
let drawIcon = null;          // app icon painter (from the 2D module)
let desktop = null;           // desktop-app extras when installed
let session = null;           // { threadId, startedAt, durationMin, step }
let tickTimer = 0;
let lastResult = null;        // what the result card is showing
let filming = false;          // a film moment is playing: the HUD is hidden and input skips it
let hold = false;             // keep the scene on the state a film moment needs, whatever the data says
let cueHandlers = {};         // per-shot hooks for title cards
let tab = 'lanes';

const store = createStore({ onChange: () => renderAll(), onStatus: renderStatus });
const S = store.state;
const now = () => Date.now();
const settings = () => S.meta.settings;

// ---------- running a rule ----------
// Returns the rule's result, or null if the rule refused. Level-ups are celebrated here; stage and tour wins by the caller.
function act(fn, { quiet } = {}) {
  try {
    const out = fn(S, now());
    store.save(out.changed || []);
    for (const e of out.events || []) if (e.type === 'level') levelUp(e.level);
    return out;
  } catch (e) {
    if (!e.code) throw e;
    if (!quiet) { toast(core.RULE_TEXT[e.code] || 'That is not allowed.'); audio.sfx('error'); }
    return null;
  }
}
function levelUp(level) {
  const fresh = core.unlocks(level).filter((u) => u.level === level).map((u) => u.name);
  const show = () => {
    toast('Level ' + level + (fresh.length ? '. Unlocked: ' + fresh.join(', ') : ''), true);
    if (scene) scene.play('level').catch(() => {}); else { map && map.celebrate('level'); audio.sfx('level'); }
  };
  if (filming || hold) afterFilm.push(show); else setTimeout(show, 900);   // never cut into a film moment
}
const afterFilm = [];
function flushAfterFilm() { while (afterFilm.length) setTimeout(afterFilm.shift(), 600); }
function toast(text, win) {
  if (dlg.open && !win) { const e = $('dlg-err'); if (e) { e.textContent = text; e.hidden = false; return; } } // a dimmed toast behind a dialog is easy to miss
  const t = h('div', { class: 'toast' + (win ? ' win' : ''), text });
  $('toasts').append(t);
  setTimeout(() => t.remove(), win ? 5200 : 3600);
}

// ---------- hover tips ----------
// One small pop-up, shown after a short pause over anything that carries data-tip. It sits in the top layer,
// so it also shows over dialogs.
const tipEl = $('tip');
let tipTimer = 0, tipFor = null;
tipEl.hidden = true;
function showTip(el) {
  if (!el.isConnected || !el.dataset.tip) return;
  tipEl.textContent = el.dataset.tip;
  tipEl.hidden = false;
  try { if (tipEl.showPopover) { if (tipEl.matches(':popover-open')) tipEl.hidePopover(); tipEl.showPopover(); } } catch (e) {}
  const r = el.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
  const y = r.top - t.height - 8 < 6 ? r.bottom + 8 : r.top - t.height - 8;
  tipEl.style.left = Math.max(6, Math.min(innerWidth - t.width - 6, r.left + r.width / 2 - t.width / 2)) + 'px';
  tipEl.style.top = y + 'px';
}
function hideTip() {
  clearTimeout(tipTimer); tipFor = null;
  if (tipEl.hidden) return;
  try { if (tipEl.matches(':popover-open')) tipEl.hidePopover(); } catch (e) {}
  tipEl.hidden = true;
}
document.addEventListener('pointerover', (e) => {
  const el = e.target.closest ? e.target.closest('[data-tip]') : null;
  if (el === tipFor) return;
  hideTip();
  if (!el || e.pointerType === 'touch') return;
  tipFor = el; tipTimer = setTimeout(() => showTip(el), 420);
});
document.addEventListener('focusin', (e) => { const el = e.target.closest ? e.target.closest('[data-tip]') : null; if (el && el.matches(':focus-visible')) { hideTip(); tipFor = el; showTip(el); } });
for (const type of ['pointerdown', 'keydown', 'focusout', 'wheel']) document.addEventListener(type, hideTip, true);

// ---------- film moments ----------
function voyageState() {
  const v = core.voyage(S.meta);
  return { systemIndex: v.systemIndex, lap: v.lap, stages: v.stages, position: v.position, focusing: !!session, trail: settings().trail };
}
function onCue(name) {
  if (CUE_SOUND[name]) audio.sfx(CUE_SOUND[name]);
  const fn = cueHandlers[name];
  if (fn) fn();
}
function showCard(eyebrow, title, sub) {
  $('cine-eyebrow').textContent = eyebrow; $('cine-title').textContent = title; $('cine-sub').textContent = sub || '';
  const card = $('cine-card');
  card.classList.remove('on'); void card.offsetWidth; card.classList.add('on');
}
function hideCard() { $('cine-card').classList.remove('on'); }
function countdown(text) {
  const el = $('cine-count');
  el.textContent = text; el.className = text === 'GO' ? 'go' : '';
  void el.offsetWidth; el.classList.add('pop');
}
function flash() { const f = $('flash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on'); }

// Play one shot with the HUD away and the letterbox on. Resolves when the shot ends or is skipped.
// With no 3D scene, or with film moments switched off, it applies the end state at once and returns false.
async function film(shot, payload, cues) {
  if (!scene) return false;
  if (!settings().cinematics) { if (payload && payload.state) scene.setState(payload.state); return false; }
  filming = true; cueHandlers = cues || {};
  closePlanet();
  document.body.classList.add('ui-hidden', 'cinema');
  try { await scene.play(shot, payload); } catch (e) { console.warn('Film moment "' + shot + '" failed:', e); }
  cueHandlers = {};
  return true;
}
function endFilm() {
  filming = false;
  document.body.classList.remove('cinema');
  if (!document.body.classList.contains('focusing')) document.body.classList.remove('ui-hidden');   // a session keeps the HUD away
  hideCard();
  updateSafeArea();
  flushAfterFilm();
}
function skipFilm(ev) {
  if (!filming || !scene) return;
  if (ev.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(ev.key)) return;
  scene.skip();
}
addEventListener('keydown', skipFilm);
addEventListener('pointerdown', skipFilm);

async function playIntro() {
  if (!scene) return;
  const v = core.voyage(S.meta), today = core.dayKey(now());
  let short = false;
  try { short = localStorage.getItem(INTRO_KEY) === today; localStorage.setItem(INTRO_KEY, today); } catch (e) {}
  await film('intro', { short }, { 'intro:reveal': () => showCard('Grand tour ' + (v.systemIndex + 1) + ' of ' + core.SYSTEMS.length + ' · ' + core.SYSTEMS[v.systemIndex].theme, core.tourName(v.systemIndex), 'Stage ' + Math.min(core.STAGES_PER_SYSTEM, Math.floor(v.position) + 1) + ' of ' + core.STAGES_PER_SYSTEM) });
  if (filming) await new Promise((r) => setTimeout(r, short ? 500 : 1300));   // let the title breathe
  endFilm();
}

// The scene should compose its shot inside whatever the HUD leaves uncovered.
function updateSafeArea() {
  if (!scene) return;
  const H = innerHeight, bar = document.querySelector('.bar').getBoundingClientRect();
  const dockTop = $('dock').offsetTop;                         // where the dock rests: offsetTop ignores the slide-away transform
  let top = Math.max(0, bar.bottom), bottom = 0;
  if (!$('focus').hidden) { top = 120; bottom = Math.min(H * 0.5, ($('f-run').hidden ? 0 : $('f-run').offsetHeight) + 40); }
  else if (!document.body.classList.contains('ui-hidden') && dockTop < H && dockTop > H * 0.3) bottom = H - dockTop;
  scene.setSafeArea({ top, right: 0, bottom, left: 0 });
  $('btn-reset').style.bottom = Math.max(14, H - dockTop + 10) + 'px';
}

// ---------- header ----------
function renderStatus(s, detail) {
  const chip = $('sync-chip');
  chip.dataset.s = s;
  chip.textContent = { loading: 'Opening…', synced: 'Saved to your account', device: 'Saved on this device only', retrying: 'Saved here; still reaching your account', error: 'Saved here; account save failed, will retry' }[s] || s;
  chip.title = detail ? String(detail) : '';
}
// The sound menu: everything unlocked is selectable, the rest shows the level that opens it.
function soundOptions(selected) {
  return openAmbience().map((o) => h('option', { value: o.id, disabled: !o.open, selected: o.id === selected, text: o.open ? (o.id === 'off' ? 'Sound: off' : o.name) : o.name + ' (level ' + o.level + ')' }));
}
let soundKey = '';
function renderSound() {
  const a = settings().ambience, key = a + '|' + core.level(S.meta.xp).level;
  if (key === soundKey) return;                               // do not rebuild a menu the pointer may be in
  soundKey = key;
  $('amb-select').replaceChildren(...soundOptions(a));
}
function openAmbience() {
  const lvl = core.level(S.meta.xp).level;
  return [{ id: 'off', name: 'Off', open: true }, ...core.unlocks(lvl).filter((u) => u.kind === 'sound')];
}
function setAmbience(id) {
  settings().ambience = id;
  store.save(['meta']);
  audio.ambience(id);
}
$('amb-select').addEventListener('change', () => setAmbience($('amb-select').value));

// ---------- heads-up display ----------
function renderHero() {
  const v = core.voyage(S.meta);
  $('tour-eyebrow').textContent = (v.lap ? 'Voyage ' + (v.lap + 1) + ' · ' : '') + 'Now riding · solar system ' + (v.systemIndex + 1) + ' of ' + core.SYSTEMS.length + ' · ' + core.SYSTEMS[v.systemIndex].theme;
  $('tour-name').textContent = core.tourName(v.systemIndex);
  const stage = Math.min(core.STAGES_PER_SYSTEM, Math.floor(v.position) + 1);
  $('tour-sub').textContent = 'Stage ' + stage + ' of ' + core.STAGES_PER_SYSTEM + ' · ' + Math.round((v.position % 1) * 100) + '% of this leg ridden';
  if (!hold) { if (scene) scene.setState(voyageState()); else if (map) map.setState(voyageState()); }
  renderLabels(v);

  const weeks = core.weeklyHistory(S, now(), 4);
  $('stat-week').textContent = weeks[3];
  const max = Math.max(1, ...weeks);
  $('stat-weeks').replaceChildren(...weeks.map((n, i) => h('div', { title: i === 3 ? 'This week' : (3 - i) + (3 - i === 1 ? ' week ago' : ' weeks ago') }, String(n), h('i', { style: 'height:' + Math.round((n / max) * 32 + 3) + 'px' }))));

  const lv = core.level(S.meta.xp);
  $('stat-level').textContent = lv.level;
  $('stat-xpbar').style.width = Math.round((lv.into / lv.need) * 100) + '%';
  $('stat-xp').textContent = lv.into + ' of ' + lv.need + ' XP';

  const st = core.streak(S.meta, now());
  $('stat-streak').textContent = st.count + (st.count === 1 ? ' day' : ' days');
  $('stat-streak-sub').textContent = (st.todayDone ? 'Today is done' : '10 min keeps it alive') + (st.kits ? ' · ' + st.kits + (st.kits === 1 ? ' kit' : ' kits') : '');

  const j = core.jerseys(S.meta);
  $('stat-stages').textContent = j.stages;
  $('stat-green').textContent = j.green;
  $('stat-polka').textContent = j.polka;
}

// Stage numbers pinned to the planets. The scene says where each planet is on screen.
let labelEls = [];
function renderLabels(v) {
  if (!scene) return;
  const box = $('labels'), next = Math.floor(v.position);
  if (labelEls.length !== v.stages.length) { labelEls = v.stages.map((_, i) => h('span', { class: 'plabel', text: String(i + 1) })); box.replaceChildren(...labelEls); }
  v.stages.forEach((st, i) => {
    labelEls[i].className = 'plabel' + (st.done ? ' done' : '') + (i === next ? ' next' : '');
    labelEls[i].style.setProperty('--lane', st.done ? LANE_COLOUR[st.lane] : '');
  });
}
let labelTick = 0;
function labelLoop() {
  requestAnimationFrame(labelLoop);
  if (!scene || filming || session || document.hidden || (labelTick++ & 1)) return;
  for (let i = 0; i < labelEls.length; i++) {
    const p = scene.screenOf(i), el = labelEls[i];
    if (!p || !p.visible) { el.style.opacity = '0'; continue; }
    el.style.opacity = '1';
    el.style.transform = 'translate(' + Math.round(p.x + p.r * 0.75) + 'px,' + Math.round(p.y + p.r * 0.75) + 'px)';
  }
}

// Click a planet to see its stage.
function closePlanet() { if (!$('planet-card').hidden) { $('planet-card').hidden = true; if (scene && !filming && !session) scene.focusPlanet(null); } }
function openPlanet(index, x, y) {
  const v = core.voyage(S.meta), st = v.stages[index];
  if (!st) return;
  const card = $('planet-card'), next = Math.floor(v.position);
  const body = st.done
    ? [h('span', { class: 'eyebrow', text: 'Stage ' + (index + 1) + ' · ' + (STAGE_NAME[st.type] || 'Stage') }), h('h3', { text: st.title || 'A finished thread' }),
      h('span', { class: 'sub', text: 'Won for ' + core.LANE_NAMES[st.lane] + (st.at ? ' on ' + new Date(st.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : '') })]
    : [h('span', { class: 'eyebrow', text: 'Stage ' + (index + 1) + ' · unridden' }), h('h3', { text: index === next ? 'You are riding towards this one' : 'Still ahead' }),
      h('span', { class: 'sub', text: index === next ? 'Finish a live thread to win it. ' + Math.round((v.position % 1) * 100) + '% of the leg is ridden.' : 'Six stages make a tour, and one finished thread wins one stage. Its terrain is set by the size of the thread that wins it: S sprint, M hilly, L mountain.' })];
  card.replaceChildren(h('button', { class: 'x', type: 'button', 'aria-label': 'Close', text: '×', tip: 'Close this and return to the wide view.', onclick: closePlanet }), ...body);
  audio.sfx('select');
  card.hidden = false;
  card.style.left = Math.max(12, Math.min(innerWidth - 292, x + 18)) + 'px';
  card.style.top = Math.max(70, Math.min(innerHeight - 160, y - 30)) + 'px';
  scene.focusPlanet(index);
}
function wireScenePointer() {
  const c = $('scene');
  let down = null;
  c.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  c.addEventListener('pointerup', (e) => {
    if (!down || !scene || filming || session) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 6) return;                       // that was a drag to look around
    const hit = scene.pick(e.clientX, e.clientY);
    if (hit && hit.kind === 'planet') openPlanet(hit.index, e.clientX, e.clientY); else closePlanet();
  });
}

// ---------- dock ----------
function setTab(name, quiet) {
  if (!quiet && name !== tab) audio.sfx('tap');
  tab = name;
  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of ['lanes', 'bay', 'log', 'why']) $('panel-' + p).hidden = p !== name;
  if ($('dock').classList.contains('collapsed') && !quiet) toggleDock();
  updateSafeArea();
}
function toggleDock() {
  const collapsed = $('dock').classList.toggle('collapsed');
  audio.sfx('tap');
  $('btn-collapse').textContent = collapsed ? 'Show dock' : 'Hide dock';
  $('btn-collapse').setAttribute('aria-expanded', String(!collapsed));
  updateSafeArea();
}
for (const b of document.querySelectorAll('.tab')) b.addEventListener('click', () => setTab(b.dataset.tab));
$('btn-collapse').addEventListener('click', toggleDock);
$('btn-reset').addEventListener('click', () => { closePlanet(); if (scene && scene.resetView) scene.resetView(); audio.sfx('tap'); });

// ---------- lanes ----------
function buildLanes() {
  const box = $('lanes');
  for (const lane of core.LANES) {
    const input = h('input', { type: 'text', id: 'add-' + lane, placeholder: 'Add an open thread…', maxlength: '200', 'aria-label': 'Add a thread to ' + core.LANE_NAMES[lane] });
    const form = h('form', { class: 'quick-add', onsubmit: (ev) => {
      ev.preventDefault();
      if (act((s, t) => core.addThread(s, { title: input.value, lane, impact: 3, effort: 'M' }, t))) { input.value = ''; audio.sfx('capture'); }
    } }, input, h('button', { class: 'btn small', type: 'submit', text: 'Add', tip: 'Add this as an open thread in ' + core.LANE_NAMES[lane] + '. Set its importance and size afterwards with Edit.' }));
    box.append(h('article', { class: 'lane', 'data-lane': lane },
      h('header', {}, h('h2', { text: core.LANE_NAMES[lane] }), h('span', { class: 'count' })),
      h('div', { class: 'live-slot' }), form, h('ol', { class: 'parked' })));
  }
}
function due(t) {
  const d = core.daysUntil(t.deadline, now());
  if (d === null) return '';
  return d < 0 ? 'overdue by ' + -d + (d === -1 ? ' day' : ' days') : d === 0 ? 'due today' : 'due in ' + d + (d === 1 ? ' day' : ' days');
}
function mins(m) { return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'; }

function goLive(id) {
  const t = S.threads[id];
  if (!act((s) => core.goLive(s, id))) return;
  if (scene && settings().cinematics) scene.play('golive', { lane: t.lane }).catch(() => {}); else audio.sfx('start');
}

function renderLanes() {
  const setup = !settings().launched;
  for (const el of $('lanes').children) {
    const lane = el.dataset.lane;
    const live = core.liveIn(S, lane);
    const ranked = core.rankLane(S, lane, now());
    el.querySelector('.count').textContent = ranked.length + ' parked';
    el.querySelector('.quick-add').hidden = !setup;

    const slot = el.querySelector('.live-slot');
    if (live) {
      // Rebuild the live card only when it changed, so its entrance animation does not replay on every save.
      const key = [live.id, live.title, live.nextStep, live.focusMin, live.deadline, live.progress].join('|');
      if (slot.dataset.key !== key) {
        slot.dataset.key = key;
        const facts = [live.focusMin ? mins(live.focusMin) + ' focused' : 'not started', due(live), live.progress ? live.progress + '% there' : ''].filter(Boolean).join(' · ');
        slot.replaceChildren(h('div', { class: 'live-card' },
          h('span', { class: 'tag', text: 'LIVE' }),
          h('h3', { text: live.title }),
          h('p', { class: 'next' }, h('b', { text: 'Next: ' }), live.nextStep || 'not set yet. You will be asked when you start.'),
          h('div', { class: 't-sub', text: facts }),
          h('div', { class: 'acts' },
            h('button', { class: 'btn primary small', text: 'Focus', tip: 'Start a timed focus session on this thread.', onclick: () => openStart(live.id) }),
            h('button', { class: 'btn win small', text: 'Finish', tip: 'Mark this thread as finished. It wins the stage and frees the lane.', onclick: () => openFinish(live.id) }),
            h('button', { class: 'btn ghost small', text: 'Park', tip: 'Set this thread aside with a resume note. Frees the lane for another.', onclick: () => openPark(live.id, null) }),
            h('button', { class: 'btn ghost small', text: 'Edit', tip: 'Change the name, importance, size, deadline or next step.', onclick: () => openThreadForm({ id: live.id }) }))));
      }
    } else {
      slot.dataset.key = '';
      slot.replaceChildren(h('div', { class: 'free', text: ranked.length ? 'Lane free. The top thread below is the best bet.' : setup ? 'Nothing here yet.' : 'Lane free and empty. Rest is allowed.' }));
    }

    el.querySelector('.parked').replaceChildren(...ranked.map((r, i) => {
      const t = r.thread;
      const why = h('div', { class: 't-why', hidden: true, text:
        'Importance ' + r.parts.importance + ' + deadline ' + r.parts.deadline + ' + nearly done ' + r.parts.finish + ', divided by size ' + r.parts.size + ' = ' + r.score });
      return h('li', {},
        h('span', { class: 'bib', text: String(i + 1) }),
        h('div', {},
          h('div', { class: 't-title', text: t.title }),
          h('div', { class: 't-sub', text: [t.resumeNote ? 'Resume: ' + t.resumeNote : t.nextStep ? 'Next: ' + t.nextStep : 'No next step yet', due(t)].filter(Boolean).join(' · ') })),
        h('button', { class: 'score', type: 'button', text: r.score.toFixed(1), tip: 'The ranking score. Click to see how it was worked out.', 'aria-label': 'Score ' + r.score + '. Show why', onclick: () => { why.hidden = !why.hidden; } }),
        h('div', { class: 't-acts' },
          h('button', { class: 'btn small', text: live ? 'Swap in' : 'Go live', tip: live ? 'Park the current live thread with a resume note and make this one live instead.' : 'Make this the one live thread in its lane.', onclick: () => { if (!live) goLive(t.id); else openPark(live.id, t.id); } }),
          h('button', { class: 'btn small ghost', text: 'Edit', tip: 'Change the name, lane, importance, size, deadline or next step.', onclick: () => openThreadForm({ id: t.id }) })),
        why);
    }));
  }
  const count = Object.values(S.threads).filter((t) => t.kind === 'thread').length;
  $('setup').hidden = !setup;
  $('btn-launch').setAttribute('aria-disabled', String(count === 0));
}
$('btn-launch').addEventListener('click', () => {
  if ($('btn-launch').getAttribute('aria-disabled') === 'true') return toast('Add at least one thread to a lane first.');
  settings().launched = true;
  store.save(['meta']);
  audio.sfx('stage');
  if (scene) scene.play('level').catch(() => {}); else map && map.celebrate('level');
  toast('The tour is on. Pick one thread per lane and make it live.', true);
});

// ---------- idea bay ----------
function lockText(ms) {
  const hrs = Math.ceil(ms / 3600000);
  return hrs >= 24 ? 'unlocks in ' + Math.floor(hrs / 24) + 'd ' + (hrs % 24) + 'h' : 'unlocks in ' + hrs + 'h';
}
function renderBay() {
  const list = core.ideas(S), open = list.filter((i) => core.ideaUnlocked(i, now())).length;
  $('bay-count').hidden = !list.length;
  $('bay-count').textContent = list.length;
  $('bay-count').className = open ? 'open' : '';
  $('ideas').replaceChildren(...list.map((idea) => {
    const unlocked = core.ideaUnlocked(idea, now());
    return h('li', { class: unlocked ? 'open' : '' },
      h('div', { class: 't-title', text: idea.title }),
      h('div', { class: 'lock', text: unlocked ? (idea.external ? 'External · ' + due(idea) : 'Unlocked. Still worth a lane?') : 'Locked · ' + lockText(core.lockRemaining(idea, now())) }),
      h('div', { class: 'acts' },
        h('button', { class: 'btn small', text: 'Promote to a lane', 'aria-disabled': unlocked ? null : 'true', tip: unlocked ? 'Give it a lane, an importance and a size, and add it to the parked list.' : 'Still locked. It opens when the countdown ends.', onclick: () => (unlocked ? openThreadForm({ ideaId: idea.id }) : toast(core.RULE_TEXT.LOCKED)) }),
        h('button', { class: 'btn small ghost', text: 'Let it go', tip: 'Drop this idea for good. No penalty.', onclick: () => { if (act((s, t) => core.dropThread(s, idea.id, t))) audio.sfx('drop'); } })));
  }));
  if (!list.length) $('ideas').replaceChildren(h('li', { class: 'none', style: 'background:none', text: 'The bay is empty. Good.' }));
}
$('idea-external').addEventListener('change', () => { $('idea-deadline').disabled = !$('idea-external').checked; });
function capture(titleInput, external, deadline) {
  const out = act((s, t) => core.captureIdea(s, { title: titleInput.value, external, deadline }, t));
  if (out) { titleInput.value = ''; audio.sfx('capture'); toast(external ? 'Logged. It can join a lane now, by swapping.' : 'Parked for 3 days. Back to the live thread.'); }
  return out;
}
$('capture').addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (capture($('idea-title'), $('idea-external').checked, $('idea-deadline').value)) { $('idea-external').checked = false; $('idea-deadline').value = ''; $('idea-deadline').disabled = true; }
});

// ---------- logbook ----------
function renderDone() {
  const done = Object.values(S.threads).filter((t) => t.kind === 'thread' && t.status === 'done').sort((a, b) => b.doneAt - a.doneAt).slice(0, 60);
  $('done-list').replaceChildren(...done.map((t) => h('li', {},
    h('span', { class: 'bib', style: 'background:' + LANE_COLOUR[t.lane], text: t.effort }),
    h('span', {}, h('b', { text: t.title }), h('span', { text: ' · ' + new Date(t.doneAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' · ' + mins(t.focusMin || 0) + ' focused' })))));
  if (!done.length) $('done-list').replaceChildren(h('li', { class: 'none', text: 'No stages won yet. The first finished thread lands here.' }));
}

function renderAll() { renderHero(); renderLanes(); renderBay(); renderDone(); renderSound(); }

// ---------- dialogs ----------
const dlg = $('dlg'), dlgIn = $('dlg-in');
let onSubmit = null;
function openDialog(title, body, submitLabel, submit, { cancel = 'Cancel', submitClass = 'primary', submitTip = '', cancelTip = 'Close this without changing anything.' } = {}) {
  onSubmit = submit;
  closePlanet();
  dlgIn.replaceChildren(h('h2', { text: title }), ...[body].flat().filter(Boolean),
    h('p', { class: 'd-err', id: 'dlg-err', role: 'alert', hidden: true }),
    h('div', { class: 'd-acts' },
      h('button', { class: 'btn ghost', type: 'button', text: cancel, tip: cancelTip, onclick: () => dlg.close() }),
      submitLabel && h('button', { class: 'btn ' + submitClass, type: 'submit', text: submitLabel, tip: submitTip || null })));
  if (!dlg.open) dlg.showModal();
  const first = dlgIn.querySelector('input[type=text],textarea');
  if (first) first.focus();
  else { const head = dlgIn.querySelector('h2'); head.tabIndex = -1; head.focus({ preventScroll: true }); }   // start reading at the top, not at the buttons
  dlg.scrollTop = 0;
}
dlgIn.addEventListener('submit', (ev) => { ev.preventDefault(); if (onSubmit && onSubmit() !== false) dlg.close(); });
function field(label, control) { // a single control gets a real <label>; a group of radios or checkboxes gets a named group
  const single = /^(INPUT|SELECT|TEXTAREA)$/.test(control.tagName);
  if (!single) control.setAttribute('aria-label', label);
  return h(single ? 'label' : 'div', { class: 'field' }, h('span', { text: label }), control);
}
function seg(name, options, value) {
  return h('div', { class: 'seg', role: 'radiogroup' }, options.map(([v, text, disabled]) =>
    h('label', {}, h('input', { type: 'radio', name, value: String(v), id: name + '-' + v, checked: String(v) === String(value), disabled: !!disabled }), text)));
}
const segValue = (name) => { const el = dlgIn.querySelector('input[name="' + name + '"]:checked'); return el ? el.value : ''; };
const nearest = (p) => [0, 25, 50, 75, 90].reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a), 0);

// Add details to a thread, or promote an idea into a lane.
function openThreadForm({ id, ideaId }) {
  const t = id ? S.threads[id] : null, idea = ideaId ? S.threads[ideaId] : null;
  const src = t || { title: idea.title, lane: 'work', impact: 3, effort: 'M', deadline: idea.deadline || '', nextStep: '', progress: 0 };
  const title = h('input', { type: 'text', id: 'f-title', value: src.title, maxlength: '200', disabled: !!idea });
  const lane = h('select', { id: 'f-lane', disabled: !!(t && t.status === 'live') }, core.LANES.map((l) => h('option', { value: l, selected: l === src.lane, text: core.LANE_NAMES[l] })));
  const deadline = h('input', { type: 'date', id: 'f-deadline', value: src.deadline || '' });
  const next = h('input', { type: 'text', id: 'f-next', value: src.nextStep || '', maxlength: '200', placeholder: 'Small and concrete, e.g. "Outline section 1"' });
  const body = [
    field('Thread', title),
    field('Lane', lane),
    field('Importance: how much does finishing this matter?', seg('f-impact', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']], src.impact)),
    field('Size: how much work is left?', seg('f-effort', Object.entries(SIZE_NAME), src.effort)),
    field('Deadline, if it has a real one', deadline),
    field('Next step', next),
    t && field('How far along?', seg('f-progress', [[0, '0%'], [25, '25%'], [50, '50%'], [75, '75%'], [90, '90%']], nearest(src.progress || 0))),
    t && t.status !== 'done' && h('p', {}, h('button', { class: 'btn small ghost', type: 'button', text: 'Drop this thread on purpose', tip: 'Abandon it deliberately. No reward, no penalty, and its lane is freed.', onclick: () => { if (session && session.threadId === t.id) return toast('End the session first.'); act((s, ts) => core.dropThread(s, t.id, ts)); dlg.close(); audio.sfx('drop'); toast('Dropped. No reward, no penalty.'); } })),
  ];
  openDialog(idea ? 'Promote to a lane' : 'Thread details', body, idea ? 'Promote' : 'Save', () => {
    const fields = { title: title.value, lane: lane.value, impact: segValue('f-impact'), effort: segValue('f-effort'), deadline: deadline.value, nextStep: next.value, progress: t ? segValue('f-progress') : 0 };
    const out = act((s, ts) => (idea ? core.promoteIdea(s, idea.id, fields, ts) : core.editThread(s, t.id, fields)));
    if (out && idea) audio.sfx('promote');
    return !!out;
  }, { submitTip: idea ? 'Add it to the chosen lane as a parked thread.' : 'Save these details.' });
}

// Park the live thread. With nextId it is a swap.
function openPark(liveId, nextId) {
  if (session && session.threadId === liveId) return toast('End the session first.');
  const live = S.threads[liveId], next = nextId ? S.threads[nextId] : null;
  const note = h('textarea', { id: 'p-note', rows: '3', maxlength: '300', placeholder: 'Where I stopped, and the first thing to do when I come back' });
  openDialog(next ? 'Swap threads' : 'Park this thread', [
    h('p', { class: 'quote', text: live.title }),
    next && h('p', { text: 'Going live instead: ' + next.title }),
    field('Resume note (required)', note),
    h('p', { text: 'A one-minute note now is what lets your head let go of this thread.' }),
  ], next ? 'Park and swap' : 'Park it', () => {
    const out = act((s) => (next ? core.swap(s, liveId, note.value, nextId) : core.park(s, liveId, note.value)));
    if (out) { if (next && scene && settings().cinematics) scene.play('golive', { lane: next.lane }).catch(() => {}); else audio.sfx(next ? 'start' : 'park'); }
    return !!out;
  }, { submitTip: next ? 'Save the note, park this thread and make the other one live.' : 'Save the note and free the lane.' });
}

function openFinish(id) {
  const t = S.threads[id];
  openDialog('Stage win?', [
    h('p', { class: 'quote', text: t.title }),
    h('p', { text: 'Only say yes if it is really finished: shipped, sent, handed over, closed. Worth ' + core.finishReward(t) + ' XP.' }),
  ], 'Yes, it is finished', () => { finishNow(id); }, { submitClass: 'win', cancel: 'Not yet', submitTip: 'Win the stage, collect the XP and free the lane.', cancelTip: 'Keep it live and carry on.' });
}

// The stage win: the rule first, then the film of it.
async function finishNow(id) {
  if (session && session.threadId === id) endSession(true, true);
  const t = S.threads[id];
  if (!t) return;
  const title = t.title, lane = t.lane, reward = core.finishReward(t), before = core.voyage(S.meta);
  hold = true;                                   // the scene stays on the old state until the film reaches the planet
  const out = act((s, ts) => core.finishThread(s, id, ts));
  if (!out) { hold = false; return; }
  hideFocus();
  const stage = out.events.find((e) => e.type === 'stage'), tour = out.events.some((e) => e.type === 'tour'), voyageDone = out.events.some((e) => e.type === 'voyage');
  const after = voyageState();
  // On a tour win the data has already moved to the next system; the arrival still happens in the one just completed.
  const arriveState = tour
    ? { ...after, systemIndex: before.systemIndex, lap: before.lap, position: core.STAGES_PER_SYSTEM, stages: S.meta.stageLog.slice(-core.STAGES_PER_SYSTEM).map((st) => ({ done: true, type: st.type, lane: st.lane })) }
    : after;
  if (scene && settings().cinematics) {
    await film('arrive', { state: arriveState }, {
      'arrive:flare': () => { flash(); showCard((STAGE_NAME[stage.stage] || 'Stage') + ' · ' + core.LANE_NAMES[lane] + ' · +' + reward + ' XP', 'Stage win', title); },
    });
    if (tour) {
      hideCard();
      await film('jump', { state: after }, { 'jump:charge': () => { setTimeout(() => { if (filming) audio.sfx('beam'); }, 1900); }, 'jump:exit': () => { flash(); showCard(voyageDone ? 'Voyage complete · a new one begins' : 'Through the event horizon', core.tourName(after.systemIndex), 'A system of ' + core.SYSTEMS[after.systemIndex].theme + '. Stage 1 of ' + core.STAGES_PER_SYSTEM); } });
      if (filming) await new Promise((r) => setTimeout(r, 1200));
    }
    hold = false;
    endFilm();
  } else {
    hold = false;
    if (scene) scene.setState(after); else if (map) { map.setState(after); map.celebrate(tour ? 'tour' : 'stage'); }
    audio.sfx(tour ? 'tour' : 'stage');
    flushAfterFilm();
  }
  if (scene) scene.setMode('bridge');
  renderAll();
  toast((voyageDone ? 'Voyage complete. ' : tour ? 'Tour won. ' : 'Stage win: ') + title + '. +' + reward + ' XP', true);
}

// ---------- focus session ----------
function openStart(id) {
  if (session) return showFocus();
  audio.unlock();
  const t = S.threads[id];
  const step = h('input', { type: 'text', id: 's-step', value: t.nextStep || '', maxlength: '200', placeholder: 'The one concrete thing you will do now' });
  const fit = (n) => Math.min(MAX_SESSION, Math.max(MIN_SESSION, Math.round(Number(n) || 50)));
  const len = h('input', { type: 'number', id: 's-len', min: String(MIN_SESSION), max: String(MAX_SESSION), step: '1', inputmode: 'numeric', value: String(fit(settings().sessionMin)), 'aria-label': 'Session length in minutes' });
  const mins = h('div', { class: 'mins' },
    h('button', { class: 'btn small', type: 'button', text: '\u2212 5', tip: 'Five minutes shorter. The minimum is ' + MIN_SESSION + '.', onclick: () => { len.value = String(fit(Number(len.value) - 5)); } }),
    len,
    h('button', { class: 'btn small', type: 'button', text: '+ 5', tip: 'Five minutes longer.', onclick: () => { len.value = String(fit(Number(len.value) + 5)); } }),
    h('span', { class: 'sub', text: 'minutes, or pick:' }),
    [20, 30, 45, 60, 90, 120].map((m) => h('button', { class: 'btn small ghost', type: 'button', text: String(m), tip: 'Set the session to ' + m + ' minutes.', onclick: () => { len.value = String(m); } })));
  openDialog('Start a focus session', [
    h('p', { class: 'quote', text: t.title }),
    t.resumeNote && h('p', { text: 'Where you left off: ' + t.resumeNote }),
    field('What exactly will you do in this session?', step),
    field('Length: any number of minutes, from ' + MIN_SESSION + ' up', mins),
  ], 'Launch', () => {
    if (!step.value.trim()) { toast('Name the step first. Small and concrete.'); return false; }
    const n = Math.round(Number(len.value));
    if (!(n >= MIN_SESSION)) { toast('A session is at least ' + MIN_SESSION + ' minutes.'); return false; }
    if (n > MAX_SESSION) { toast('The longest session is ' + MAX_SESSION + ' minutes. Take a break and start another.'); return false; }
    act((s) => core.setNextStep(s, id, step.value));
    if (n !== settings().sessionMin) { settings().sessionMin = n; store.save(['meta']); }
    launch(id, n, step.value.trim());
  }, { submitTip: 'Countdown, ignition, then the clock starts.' });
}
// Countdown and ignition first; the clock starts only when the film is over, so the launch costs no session time.
async function launch(threadId, durationMin, step) {
  askNotify();
  // The scene pauses its shots while the window is hidden. If you launch and switch straight to your work,
  // the clock must still start, so it never waits more than a few seconds for the film.
  const shot = film('launch', null, { 'launch:3': () => countdown('3'), 'launch:2': () => countdown('2'), 'launch:1': () => countdown('1'), 'launch:ignite': () => countdown('GO') });
  const played = await Promise.race([shot, new Promise((r) => setTimeout(() => r('late'), 6500))]);
  if (!played) audio.sfx('start');
  startSession(threadId, durationMin, step);
  if (played === 'late') shot.then((p) => { if (p) endFilm(); sceneFocusMode(); }); else if (played) endFilm();
}
function saveSession() { try { session ? localStorage.setItem(SESSION_KEY, JSON.stringify(session)) : localStorage.removeItem(SESSION_KEY); } catch (e) {} }
function startSession(threadId, durationMin, step) {
  session = { threadId, startedAt: now(), durationMin, step };
  saveSession();
  showFocus();
  renderHero();
}
function sceneFocusMode() { if (scene) scene.setMode(settings().calm ? 'dim' : 'focus'); }
function showFocus() {
  const t = S.threads[session.threadId];
  if (!t) { session = null; saveSession(); return; }
  $('focus').style.setProperty('--lane', LANE_COLOUR[t.lane]);
  $('f-lane').textContent = core.LANE_NAMES[t.lane];
  $('f-title').textContent = t.title;
  $('f-step').textContent = session.step;
  $('f-stuck-form').hidden = true;
  $('f-dim').hidden = !scene;
  $('f-dim').setAttribute('aria-pressed', String(!!settings().calm));
  $('f-dim').textContent = settings().calm ? 'Brighten the scene' : 'Dim the scene';
  $('f-amb').replaceChildren(...soundOptions(settings().ambience));
  $('f-run-top').hidden = false; $('f-run').hidden = false; $('f-result').hidden = true; $('focus').hidden = false;
  document.body.classList.add('focusing', 'ui-hidden');
  sceneFocusMode();
  updateSafeArea();
  clearInterval(tickTimer);
  tickTimer = setInterval(tick, 500);
  tick();
}
function tick() {
  if (!session) return;
  const total = session.durationMin * 60000, left = session.startedAt + total - now();
  if (left <= 0) return endSession(false);
  const sec = Math.ceil(left / 1000), text = String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  $('f-time').textContent = text;
  $('f-bar').style.width = (100 - (left / total) * 100).toFixed(1) + '%';
  document.title = text + ' · Closing threads';
}
// early = ended by hand. Either way only the minutes actually ridden are logged.
function endSession(early, silent) {
  if (!session) return;
  clearInterval(tickTimer);
  const s = session, end = Math.min(now(), s.startedAt + s.durationMin * 60000);
  const minutes = Math.min(s.durationMin, Math.floor((end - s.startedAt) / 60000));
  session = null; saveSession();
  document.title = 'Closing threads';
  const t = S.threads[s.threadId];
  const hadToday = core.streak(S.meta, now()).todayDone;
  const out = t && t.status === 'live' && minutes > 0 ? act((st) => core.logSession(st, s.threadId, minutes, end), { quiet: true }) : null;
  renderHero();
  const streakNow = core.streak(S.meta, now());
  if (!hadToday && streakNow.todayDone) setTimeout(() => { audio.sfx('streak'); toast('Streak: ' + streakNow.count + (streakNow.count === 1 ? ' day' : ' days'), true); }, silent ? 0 : 1400);
  if (silent) return;
  if (!early) { audio.sfx('done'); notify('Session done: ' + (t ? t.title : '') + '. Take a break.'); }
  lastResult = { threadId: s.threadId, minutes, durationMin: s.durationMin };
  if (t) showResult(t, minutes, !!out, early);
}
function showResult(t, minutes, logged, early) {
  $('r-lane').textContent = core.LANE_NAMES[t.lane];
  $('r-title').textContent = early ? 'Session ended early' : 'Session done';
  $('r-xp').textContent = logged ? '+' + minutes + ' XP' : 'Under a minute: nothing logged';
  const rest = minutes >= 80 ? 15 : minutes >= 40 ? 10 : 5;
  $('r-note').textContent = logged ? mins(minutes) + ' on "' + t.title + '". Stand up, look far away, take about ' + rest + ' minutes. Breaks restore energy more than they add output, so take one you will enjoy.' : 'No harm done. Start again when you are ready.';
  const current = nearest(t.progress || 0);
  $('r-progress').replaceChildren(...[0, 25, 50, 75, 90].map((p) => h('label', {}, h('input', { type: 'radio', name: 'r-prog', id: 'r-prog-' + p, value: String(p), checked: p === current, onchange: () => act((s) => core.setProgress(s, t.id, p)) }), p + '%')));
  $('f-run-top').hidden = true; $('f-run').hidden = true; $('f-result').hidden = false; $('focus').hidden = false;
  $('focus').style.setProperty('--lane', LANE_COLOUR[t.lane]);
  document.body.classList.add('focusing', 'ui-hidden');
  updateSafeArea();
}
function hideFocus() {
  $('focus').hidden = true; clearInterval(tickTimer);
  document.body.classList.remove('focusing');
  if (!filming) document.body.classList.remove('ui-hidden');
}
function closeFocus() { hideFocus(); if (scene) scene.setMode('bridge'); updateSafeArea(); }

$('f-end').addEventListener('click', () => endSession(true));
$('f-dim').addEventListener('click', () => { settings().calm = !settings().calm; store.save(['meta']); showFocus(); });
$('f-stuck').addEventListener('click', () => { $('f-stuck-form').hidden = !$('f-stuck-form').hidden; if (!$('f-stuck-form').hidden) $('f-stuck-step').focus(); updateSafeArea(); });
$('f-stuck-form').addEventListener('submit', (ev) => { // shrink the step: bank what was ridden, restart at 10 minutes
  ev.preventDefault();
  const step = $('f-stuck-step').value.trim();
  if (!step) return toast('Name the 10-minute version.');
  const id = session.threadId;
  endSession(true, true);
  act((s) => core.setNextStep(s, id, step));
  $('f-stuck-step').value = '';
  audio.sfx('start');
  startSession(id, 10, step);
});
$('f-capture').addEventListener('submit', (ev) => { ev.preventDefault(); capture($('f-idea'), false, ''); });
$('f-amb').addEventListener('change', () => setAmbience($('f-amb').value));
$('r-again').addEventListener('click', () => { const id = lastResult.threadId; closeFocus(); if (S.threads[id] && S.threads[id].status === 'live') openStart(id); });
$('r-finish').addEventListener('click', () => { const id = lastResult.threadId; if (S.threads[id] && S.threads[id].status === 'live') finishNow(id); else closeFocus(); });
$('r-back').addEventListener('click', closeFocus);

// A session that was running when the app closed: resume it, or bank it if its time ran out meanwhile.
function restoreSession() {
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch (e) { session = null; }
  if (!session || !session.threadId || !session.startedAt) { session = null; return false; }
  if (!S.threads[session.threadId]) { session = null; saveSession(); return false; }
  if (now() >= session.startedAt + session.durationMin * 60000) { sceneFocusMode(); endSession(false); } else showFocus();
  return true;
}

// ---------- settings ----------
$('btn-settings').addEventListener('click', () => {
  const set = settings(), lvl = core.level(S.meta.xp).level;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = h('div', { class: 'days' }, [1, 2, 3, 4, 5, 6, 0].map((d) => h('label', {}, h('input', { type: 'checkbox', id: 'rest-' + d, value: String(d), checked: (set.restDays || []).includes(d) }), names[d])));
  const vol = h('input', { type: 'range', id: 'set-vol', min: '0', max: '1', step: '0.05', value: String(set.volume), oninput: () => audio.setVolume(vol.value) });
  const sfx = h('input', { type: 'checkbox', id: 'set-sfx', checked: set.sfx });
  const cine = h('input', { type: 'checkbox', id: 'set-cine', checked: set.cinematics !== false });
  const quality = h('select', { id: 'set-quality' }, [['auto', 'Automatic (recommended)'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low'], ['flat', 'Flat 2D map (lightest)']].map(([v, text]) => h('option', { value: v, selected: v === (set.quality || 'auto'), text })));
  const trails = core.unlocks(lvl).filter((u) => u.kind === 'trail');
  const backup = h('button', { class: 'btn small ghost', type: 'button', text: 'Copy a backup of my data', tip: 'Copy everything the app has saved as text, to paste somewhere safe.', onclick: () => navigator.clipboard.writeText(store.backup()).then(() => toast('Backup copied. Paste it somewhere safe.'), () => toast('Copy was blocked by the browser.')) });
  openDialog('Settings', [
    field('Scene quality', quality),
    h('label', { class: 'check' }, cine, 'Film moments: opening, launch, stage win, black hole jump'),
    field('Jersey and trail', seg('set-trail', trails.map((u) => [u.id, u.open ? u.name.replace(' trail', '') : u.name.replace(' trail', '') + ' · L' + u.level, !u.open]), set.trail)),
    field('Planned rest days (they never break the streak)', days),
    field('Volume', vol),
    h('label', { class: 'check' }, sfx, 'Sound cues'),
    h('p', {}, backup),
  ], 'Save', () => {
    const was = set.quality || 'auto';
    set.restDays = [...dlgIn.querySelectorAll('.days input:checked')].map((i) => Number(i.value));
    set.volume = Number(vol.value); set.sfx = sfx.checked; set.cinematics = cine.checked; set.trail = segValue('set-trail') || set.trail; set.quality = quality.value;
    audio.setVolume(set.volume); audio.setSfx(set.sfx);
    store.save(['meta']);
    audio.sfx('tap');
    if (set.quality !== was) initVisuals();
  }, { submitTip: 'Save these settings.' });
});

// ---------- the short guide ----------
function openGuide() {
  const item = (title, text) => h('li', {}, h('b', { text: title }), h('span', { text }));
  openDialog('How it works', h('ul', { class: 'guide' },
    item('A thread', 'Any unfinished line of effort in your life: a run of tasks that stays open in your head until you finish it or let it go. A job application, a course, a tax return, a difficult conversation. A single errand is too small to be a thread, and a wish with no end ("get fitter") is too vague: give it an ending first.'),
    item('Four lanes, one live thread in each', 'Work, Career, Learning & projects, Life. Everything else in a lane is parked and ranked. To switch, you park the live thread with a one-line resume note, so your head can let go of it.'),
    item('What moves you to the next planet', 'Finishing one thread, from any lane. Not all four lanes: one finished thread is one planet. Focus minutes carry the rider along the road, up to nine tenths of the way, and pressing Finish on a live thread lands you there.'),
    item('Why a tour has six stages', 'Six planets make a tour because, at one or two finished threads a week, six is about a month. So each solar system is roughly a month of finishing: far enough to mean something, near enough to see the end from the start.'),
    item('The voyage', 'You ride out of the ship that brought you. The ship that brought you stays behind. At the sixth planet a different one is waiting: a horizon ship, armoured and shielded for one crossing, and it takes you through the black hole at the end of the road into the next system. There are four: rocky worlds, gas giants, ice worlds and molten worlds. After the fourth the voyage is complete, and a new one begins.'),
    item('The size of a thread shapes its planet', 'S is a sprint stage, M a hilly stage, L a mountain stage. Sprint and mountain wins are counted separately, like the green and polka-dot jerseys.'),
    item('The idea bay', 'New ideas are welcome, but not today. Capture one in a line and it is locked for 3 days. If it still matters then, it can join a lane. Something another person needs by a real deadline can skip the lock.'),
    item('Focus sessions', 'Name one concrete step, choose any length from ' + MIN_SESSION + ' minutes, and launch. Only focused minutes and finished threads earn XP. A session of 10 minutes or more keeps the daily streak alive.')),
  null, null, { cancel: 'Close', cancelTip: 'Close the guide.' });
}
$('btn-help').addEventListener('click', openGuide);
$('btn-more').addEventListener('click', openGuide);

// ---------- desktop app extras (only when installed from the Claude desktop app) ----------
async function askNotify() {
  try { if (desktop && desktop.notification && (await desktop.permissions.state('notifications')) === 'prompt') await desktop.permissions.request(['notifications']); } catch (e) {}
}
function notify(body) {
  if (!desktop || !desktop.notification || document.hasFocus()) return;
  desktop.notification.show({ body: body.slice(0, 280) }).catch(() => {});
}
async function connectDesktop() {
  try {
    desktop = window.claude && window.claude.use ? await window.claude.use('desktop') : null;
    if (!desktop) return;
    if (desktop.app && drawIcon) desktop.app.dock.setIcon(drawIcon(256)).catch(() => {});
    const btn = $('btn-install');
    const offer = (state) => {
      if (state === 'opened' || state === 'cancelled') return;
      const open = state === 'installed' && desktop.install.open;
      if (!desktop.window && (open || state === 'available')) {
        btn.hidden = false; btn.textContent = open ? 'Open the app' : 'Install as app';
        btn.onclick = () => desktop.install[open ? 'open' : 'request']().then(offer, () => {});
      } else btn.hidden = true;
    };
    offer(await desktop.install.state());
  } catch (e) {}
}

// ---------- the picture: 3D scene, or the 2D map if that is not possible ----------
let visualsBusy = false, flatModule = null;
async function initVisuals() {
  if (visualsBusy) return;
  visualsBusy = true;
  const want3d = (settings().quality || 'auto') !== 'flat';
  try {
    if (!drawIcon) { try { const v = await import('./visuals.js'); drawIcon = v.drawAppIcon; flatModule = v; } catch (e) {} }
    if (scene && !want3d) { scene.destroy(); scene = null; labelEls = []; $('labels').replaceChildren(); }
    if (map && want3d) { map.destroy(); map = null; }
    if (want3d && !scene) {
      try {
        const m = await import('./scene3d.js');
        scene = await m.createScene($('scene'), { onCue });
      } catch (e) { scene = null; console.warn('3D scene unavailable, using the 2D map:', (e && (e.code || e.message)) || e); }
    }
    if (scene) {
      document.body.classList.remove('flat');
      scene.setQuality(settings().quality || 'auto');
      scene.setState(voyageState());
      updateSafeArea();
      scene.start();
    } else {
      document.body.classList.add('flat');
      if (!map && flatModule) { map = flatModule.createVoyageMap($('map')); map.setState(voyageState()); map.start(); }
    }
  } finally { visualsBusy = false; }
  $('btn-reset').hidden = !(scene && scene.resetView);
  renderHero();
}

// ---------- boot ----------
async function boot(saved) {
  buildLanes();
  audio.setVolume(settings().volume);
  audio.setSfx(settings().sfx);
  if (saved && saved.tab) setTab(saved.tab, true);
  renderAll();
  if (saved && saved.idea) $('idea-title').value = saved.idea;
  // Browsers hold sound back until the first click; start the chosen ambience then.
  addEventListener('pointerdown', () => { audio.unlock(); if (settings().ambience !== 'off') audio.ambience(settings().ambience); }, { once: true });
  store.connect();
  wireScenePointer();
  addEventListener('resize', () => { if (scene) scene.resize(); else if (map) map.resize(); updateSafeArea(); });
  new ResizeObserver(updateSafeArea).observe($('dock'));
  setInterval(() => { if ($('focus').hidden && !dlg.open && !filming) { renderBay(); renderHero(); renderLanes(); } }, 60000); // locks count down, the day rolls over
  await initVisuals();
  connectDesktop();
  requestAnimationFrame(labelLoop);
  if (!restoreSession() && !(saved && saved.tab)) playIntro();   // no title sequence on top of a running session or a hot reload
}
// Keep a half-typed idea and the open tab across a republish of the page.
const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => ({ idea: $('idea-title').value, tab }));
if (hot && hot.ready) hot.ready(boot); else boot((hot && hot.data) || {});
