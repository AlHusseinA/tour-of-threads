// core.js — the rules of the app. Pure logic: no DOM, no storage, no clock of its own.
// Every function takes the time as an argument so behaviour is testable (see test/core.test.js).
// Rule functions change the state they are given and return { changed: [doc ids], events: [...] }.
// A broken rule throws RuleError with a stable .code the UI turns into a sentence.

export const LANES = ['work', 'career', 'learning', 'life'];
export const LANE_NAMES = { work: 'Work', career: 'Career', learning: 'Learning & projects', life: 'Life' };
export const LOCK_DAYS = 3;            // cooling-off for new ideas
export const STAGES_PER_SYSTEM = 6;    // threads to finish to win one tour
export const LEG_MINUTES = 300;        // focus minutes that carry the rider 100% of a leg (capped at 90%)
export const STREAK_MIN_SESSION = 10;  // minutes a session needs to count for the streak
export const MAX_KITS = 2;

const DAY = 86400000;
const SIZE_WEIGHT = { S: 1, M: 1.5, L: 2.2 };
const SIZE_BONUS = { S: 0, M: 40, L: 100 };
const STAGE_TYPE = { S: 'sprint', M: 'hilly', L: 'mountain' };

export class RuleError extends Error {
  constructor(code, extra = {}) { super(code); this.code = code; Object.assign(this, extra); }
}

// ---------- state ----------
export function defaultMeta() {
  return {
    v: 1,
    xp: 0,
    legMin: 0,        // focus minutes since the last finished thread
    stagesWon: 0,     // threads finished, ever
    stageLog: [],     // [{ type, lane, at }] newest last, capped
    days: {},         // 'YYYY-MM-DD' -> { min, ok } (ok = had a session long enough for the streak)
    settings: { launched: false, restDays: [], sessionMin: 50, sfx: true, ambience: 'off', volume: 0.5, trail: 'yellow', quality: 'auto', cinematics: true, calm: false },
  };
}
export function newState() { return { threads: {}, meta: defaultMeta() }; }

// Fill in anything missing from a saved meta document (older versions, partial writes).
export function normaliseMeta(saved) {
  const d = defaultMeta();
  const m = { ...d, ...(saved || {}) };
  m.settings = { ...d.settings, ...((saved && saved.settings) || {}) };
  m.days = { ...(m.days || {}) };
  m.stageLog = Array.isArray(m.stageLog) ? m.stageLog.slice() : [];
  return m;
}

let seq = 0;
function newId(now) { seq = (seq + 1) % 1296; return 't' + now.toString(36) + seq.toString(36).padStart(2, '0') + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0'); }

// ---------- dates (local time) ----------
export function dayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function keyToTs(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); }
export function weekStart(ts) { // Monday 00:00 local
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
export function daysUntil(deadline, now) {
  if (!deadline || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return null;
  return Math.round((keyToTs(deadline) - startOfDay(now)) / DAY);
}

// ---------- threads ----------
function clampInt(v, lo, hi, dflt) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
function clean(text) { return String(text == null ? '' : text).trim().slice(0, 300); }
function threadFields(f) {
  if (!LANES.includes(f.lane)) throw new RuleError('BAD_LANE');
  return {
    lane: f.lane,
    impact: clampInt(f.impact, 1, 5, 3),
    effort: SIZE_WEIGHT[f.effort] ? f.effort : 'M',
    deadline: daysUntil(f.deadline, 0) === null ? '' : f.deadline,
    nextStep: clean(f.nextStep),
    progress: clampInt(f.progress, 0, 100, 0),
  };
}
function need(state, id, kind = 'thread') {
  const t = state.threads[id];
  if (!t || t.kind !== kind) throw new RuleError('NOT_FOUND');
  return t;
}

export function liveIn(state, lane) {
  return Object.values(state.threads).find((t) => t.kind === 'thread' && t.status === 'live' && t.lane === lane) || null;
}

// Brain dump: only before launch. Afterwards everything new goes through the idea bay.
export function addThread(state, fields, now) {
  if (state.meta.settings.launched) throw new RuleError('USE_IDEA_BAY');
  const title = clean(fields.title);
  if (!title) throw new RuleError('NEED_TITLE');
  const id = newId(now);
  state.threads[id] = { id, kind: 'thread', title, status: 'parked', resumeNote: '', focusMin: 0, createdAt: now, doneAt: 0, ...threadFields(fields) };
  return { id, changed: [id], events: [] };
}

export function editThread(state, id, fields) {
  const t = need(state, id);
  const title = clean(fields.title);
  if (!title) throw new RuleError('NEED_TITLE');
  const f = threadFields({ ...fields, lane: t.status === 'live' ? t.lane : fields.lane }); // a live thread keeps its lane
  Object.assign(t, f, { title });
  return { changed: [id], events: [] };
}

export function setNextStep(state, id, text) {
  need(state, id).nextStep = clean(text);
  return { changed: [id], events: [] };
}

export function setProgress(state, id, progress) {
  need(state, id).progress = clampInt(progress, 0, 100, 0);
  return { changed: [id], events: [] };
}

export function goLive(state, id) {
  const t = need(state, id);
  if (t.status !== 'parked') throw new RuleError('NOT_PARKED');
  const busy = liveIn(state, t.lane);
  if (busy) throw new RuleError('LANE_BUSY', { liveId: busy.id });
  t.status = 'live';
  return { changed: [id], events: [] };
}

// Parking needs a ready-to-resume note: where you stopped and what comes next.
export function park(state, id, resumeNote) {
  const t = need(state, id);
  if (t.status !== 'live') throw new RuleError('NOT_LIVE');
  const note = clean(resumeNote);
  if (!note) throw new RuleError('NEED_RESUME_NOTE');
  t.status = 'parked';
  t.resumeNote = note;
  return { changed: [id], events: [] };
}

export function swap(state, liveId, resumeNote, nextId) {
  const a = need(state, liveId), b = need(state, nextId);
  if (a.status !== 'live') throw new RuleError('NOT_LIVE');
  if (b.status !== 'parked') throw new RuleError('NOT_PARKED');
  if (a.lane !== b.lane) throw new RuleError('DIFFERENT_LANES');
  park(state, liveId, resumeNote); // throws before anything changes if the note is missing
  b.status = 'live';
  return { changed: [liveId, nextId], events: [] };
}

export function dropThread(state, id, now) {
  const t = state.threads[id];
  if (!t) throw new RuleError('NOT_FOUND');
  if (t.status === 'done') throw new RuleError('ALREADY_DONE');
  t.status = 'dropped';
  t.doneAt = now;
  return { changed: [id], events: [] };
}

// ---------- idea bay ----------
export function captureIdea(state, fields, now) {
  const title = clean(fields.title);
  if (!title) throw new RuleError('NEED_TITLE');
  const external = !!fields.external;
  if (external && daysUntil(fields.deadline, now) === null) throw new RuleError('NEED_DEADLINE');
  const id = newId(now);
  state.threads[id] = {
    id, kind: 'idea', title, status: 'idea', external,
    deadline: external ? fields.deadline : '',
    createdAt: now, lockedUntil: external ? now : now + LOCK_DAYS * DAY,
  };
  return { id, changed: [id], events: [] };
}
export function ideaUnlocked(idea, now) { return now >= (idea.lockedUntil || 0); }
export function lockRemaining(idea, now) { return Math.max(0, (idea.lockedUntil || 0) - now); }

export function promoteIdea(state, id, fields, now) {
  const idea = need(state, id, 'idea');
  if (!ideaUnlocked(idea, now)) throw new RuleError('LOCKED');
  const f = threadFields({ deadline: idea.deadline, ...fields });
  state.threads[id] = { id, kind: 'thread', title: idea.title, status: 'parked', resumeNote: '', focusMin: 0, createdAt: idea.createdAt, doneAt: 0, external: !!idea.external, ...f };
  return { changed: [id], events: [] };
}

// ---------- ranking ----------
function deadlinePressure(deadline, now) {
  const d = daysUntil(deadline, now);
  if (d === null) return 0;
  if (d <= 0) return 10;
  if (d <= 3) return 8;
  if (d <= 7) return 6;
  if (d <= 14) return 4;
  if (d <= 30) return 2;
  return 1;
}
// score = (importance x 2 + deadline pressure + finish-line bonus) / size weight
export function score(thread, now) {
  const parts = {
    importance: thread.impact * 2,
    deadline: deadlinePressure(thread.deadline, now),
    finish: Math.round(((thread.progress || 0) / 100) * 4 * 10) / 10,
    size: SIZE_WEIGHT[thread.effort] || 1.5,
  };
  return { score: Math.round(((parts.importance + parts.deadline + parts.finish) / parts.size) * 10) / 10, parts };
}
export function rankLane(state, lane, now) {
  return Object.values(state.threads)
    .filter((t) => t.kind === 'thread' && t.status === 'parked' && t.lane === lane)
    .map((t) => ({ thread: t, ...score(t, now) }))
    .sort((a, b) => b.score - a.score || a.thread.createdAt - b.thread.createdAt);
}
export function ideas(state) {
  return Object.values(state.threads).filter((t) => t.kind === 'idea' && t.status === 'idea').sort((a, b) => a.lockedUntil - b.lockedUntil);
}

// ---------- XP and levels ----------
export function level(xp) {
  const lvl = Math.floor(Math.sqrt(Math.max(0, xp) / 120)) + 1;
  const floor = 120 * (lvl - 1) ** 2, next = 120 * lvl ** 2;
  return { level: lvl, into: xp - floor, need: next - floor, floor, next };
}
function award(state, xp, events) {
  const before = level(state.meta.xp).level;
  state.meta.xp += xp;
  const after = level(state.meta.xp).level;
  if (after > before) events.push({ type: 'level', level: after });
}

// A finished focus session. Only work on a live thread counts.
export function logSession(state, id, minutes, now) {
  const t = need(state, id);
  if (t.status !== 'live') throw new RuleError('NOT_LIVE');
  const min = Math.floor(Number(minutes) || 0);
  if (min < 1) return { changed: [], events: [] };
  const events = [];
  t.focusMin = (t.focusMin || 0) + min;
  const key = dayKey(now);
  const day = state.meta.days[key] || { min: 0, ok: false };
  state.meta.days[key] = { min: day.min + min, ok: day.ok || min >= STREAK_MIN_SESSION };
  state.meta.legMin += min;
  award(state, min, events);
  pruneDays(state.meta, now);
  return { changed: [id, 'meta'], events };
}
function pruneDays(meta, now) {
  const keys = Object.keys(meta.days);
  if (keys.length <= 420) return;
  const cutoff = dayKey(now - 400 * DAY);
  for (const k of keys) if (k < cutoff) delete meta.days[k];
}

export function finishThread(state, id, now) {
  const t = need(state, id);
  if (t.status !== 'live') throw new RuleError('NOT_LIVE');
  const events = [];
  t.status = 'done';
  t.doneAt = now;
  t.progress = 100;
  const m = state.meta;
  m.stagesWon += 1;
  m.legMin = 0;
  m.stageLog.push({ type: STAGE_TYPE[t.effort] || 'hilly', lane: t.lane, at: now, title: t.title });
  if (m.stageLog.length > 300) m.stageLog = m.stageLog.slice(-300);
  events.push({ type: 'stage', stage: STAGE_TYPE[t.effort] || 'hilly', lane: t.lane });
  if (m.stagesWon % STAGES_PER_SYSTEM === 0) events.push({ type: 'tour', tour: m.stagesWon / STAGES_PER_SYSTEM });
  if (m.stagesWon % (STAGES_PER_SYSTEM * SYSTEMS.length) === 0) events.push({ type: 'voyage', voyage: m.stagesWon / (STAGES_PER_SYSTEM * SYSTEMS.length) });
  award(state, 60 + 20 * t.impact + (SIZE_BONUS[t.effort] || 0), events);
  return { changed: [id, 'meta'], events };
}
export function finishReward(thread) { return 60 + 20 * thread.impact + (SIZE_BONUS[thread.effort] || 0); }

// ---------- weekly headline ----------
export function weeklyHistory(state, now, weeks = 4) {
  const thisWeek = weekStart(now);
  const out = new Array(weeks).fill(0);
  for (const s of state.meta.stageLog) {
    const back = Math.round((thisWeek - weekStart(s.at)) / (7 * DAY));
    if (back >= 0 && back < weeks) out[weeks - 1 - back] += 1;
  }
  return out;
}
export function finishedThisWeek(state, now) { return weeklyHistory(state, now, 1)[0]; }

// ---------- streak ----------
// Active day: +1. Planned rest day: ignored. Missed day: uses a puncture kit if one is held, else resets.
// A kit is earned at every 7th streak day (at most MAX_KITS held). Today only counts once it is done.
export function streak(meta, now) {
  const today = dayKey(now);
  const keys = Object.keys(meta.days).filter((k) => meta.days[k] && meta.days[k].ok && k <= today).sort();
  const rest = meta.settings.restDays || [];
  let count = 0, kits = 0;
  if (keys.length) {
    const d = new Date(keyToTs(keys[0]));
    for (let guard = 0; guard < 4000; guard++) {
      const k = dayKey(d.getTime());
      if (k > today) break;
      if (meta.days[k] && meta.days[k].ok) {
        count += 1;
        if (count % 7 === 0) kits = Math.min(MAX_KITS, kits + 1);
      } else if (k !== today && !rest.includes(d.getDay())) {
        if (count > 0 && kits > 0) kits -= 1; else count = 0;
      }
      d.setDate(d.getDate() + 1);
    }
  }
  return { count, kits, todayDone: !!(meta.days[today] && meta.days[today].ok) };
}

// ---------- voyage (what the map draws) ----------
export function voyage(meta) {
  const won = meta.stagesWon || 0;
  const inSystem = won % STAGES_PER_SYSTEM;
  const recent = inSystem ? meta.stageLog.slice(-inSystem) : [];
  const stages = [];
  for (let i = 0; i < STAGES_PER_SYSTEM; i++) {
    const s = recent[i];
    stages.push(i < inSystem ? { done: true, type: (s && s.type) || 'hilly', lane: (s && s.lane) || 'work', title: (s && s.title) || '', at: (s && s.at) || 0 } : { done: false });
  }
  const leg = Math.min(0.9, Math.round(((meta.legMin || 0) / LEG_MINUTES) * 100) / 100);
  const tours = Math.floor(won / STAGES_PER_SYSTEM);
  // Four systems make a voyage. After the fourth, lap counts up and the route begins again at the first.
  return { systemIndex: tours % SYSTEMS.length, lap: Math.floor(tours / SYSTEMS.length), stages, position: inSystem + leg, stagesWon: won };
}
// The four solar systems of a voyage. A black hole at the end of each carries you to the next.
export const SYSTEMS = [
  { name: 'Tour of Kepler', theme: 'rocky worlds' },
  { name: 'Giro di Andromeda', theme: 'gas giants' },
  { name: 'Vuelta a Vega', theme: 'ice worlds' },
  { name: 'Ronde van Rigel', theme: 'molten worlds' },
];
export function tourName(systemIndex) { return SYSTEMS[((systemIndex % SYSTEMS.length) + SYSTEMS.length) % SYSTEMS.length].name; }
export function jerseys(meta) {
  let green = 0, polka = 0;
  for (const s of meta.stageLog) { if (s.type === 'sprint') green += 1; if (s.type === 'mountain') polka += 1; }
  return { green, polka, stages: meta.stagesWon || 0, tours: Math.floor((meta.stagesWon || 0) / STAGES_PER_SYSTEM) };
}

// ---------- unlocks ----------
const UNLOCKS = [
  { id: 'brown', kind: 'sound', name: 'Deep-space hum', level: 1 },
  { id: 'pink', kind: 'sound', name: 'Pink noise', level: 1 },
  { id: 'white', kind: 'sound', name: 'White noise', level: 1 },
  { id: 'bach', kind: 'sound', name: 'Bach: Prelude in C', level: 1 },
  { id: 'score', kind: 'sound', name: 'Soft drift', level: 1 },
  { id: 'yellow', kind: 'trail', name: 'Yellow trail', level: 1 },
  { id: 'rain', kind: 'sound', name: 'Rain on the visor', level: 2 },
  { id: 'green', kind: 'trail', name: 'Green trail', level: 3 },
  { id: 'engine', kind: 'sound', name: 'Ion engine', level: 4 },
  { id: 'polka', kind: 'trail', name: 'Polka trail', level: 5 },
  { id: 'wind', kind: 'sound', name: 'Solar wind', level: 6 },
  { id: 'rainbow', kind: 'trail', name: 'Rainbow trail', level: 8 },
];
export function unlocks(lvl) { return UNLOCKS.map((u) => ({ ...u, open: lvl >= u.level })); }

// Sentences for broken rules, in one place so the UI and tests agree on the codes.
export const RULE_TEXT = {
  NEED_TITLE: 'Give it a name first.',
  BAD_LANE: 'Pick one of the four lanes.',
  USE_IDEA_BAY: 'The tour has started. New things go into the idea bay first.',
  LANE_BUSY: 'This lane already has a live thread. Finish it, or park it with a resume note.',
  NEED_RESUME_NOTE: 'Write where you stopped and what comes next. One line is enough.',
  NEED_DEADLINE: 'An external demand needs a real deadline.',
  LOCKED: 'Still cooling off. It unlocks when the timer runs out.',
  NOT_LIVE: 'Only the live thread in a lane can do that.',
  NOT_PARKED: 'That thread is not parked.',
  NOT_FOUND: 'That thread no longer exists.',
  DIFFERENT_LANES: 'A swap happens inside one lane.',
  ALREADY_DONE: 'That thread is already finished.',
};
