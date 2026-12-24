// Behaviour tests for the rules module. One seam: the public functions of core.js.
// Expected values are worked out by hand from docs/PRD.md, never recomputed the way the code does.
// Run with: node --test test/core.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../app/core.js';

const DAY = 86400000;
const at = (iso) => new Date(iso).getTime(); // no zone suffix: local time, so the tests pass in any time zone
const NOW = at('2026-12-24T10:00:00'); // a Thursday

function launched() {
  const s = core.newState();
  s.meta.settings.launched = true;
  return s;
}
function withThread(s, fields = {}, now = NOW) {
  const wasLaunched = s.meta.settings.launched;
  s.meta.settings.launched = false;
  const id = core.addThread(s, { title: 'Write the workshop', lane: 'work', impact: 4, effort: 'M', nextStep: 'Outline section 1', ...fields }, now).id;
  s.meta.settings.launched = wasLaunched;
  return id;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

// ---------- brain dump ----------
test('a thread added during the brain dump starts parked in its lane', () => {
  const s = core.newState();
  const { id } = core.addThread(s, { title: '  Tax return ', lane: 'life', impact: 5, effort: 'S' }, NOW);
  assert.equal(s.threads[id].status, 'parked');
  assert.equal(s.threads[id].title, 'Tax return');
  assert.equal(s.threads[id].lane, 'life');
});

test('a thread needs a title and a real lane', () => {
  const s = core.newState();
  assert.equal(code(() => core.addThread(s, { title: '   ', lane: 'work' }, NOW)), 'NEED_TITLE');
  assert.equal(code(() => core.addThread(s, { title: 'x', lane: 'hobbies' }, NOW)), 'BAD_LANE');
});

test('after launch, new threads must come through the idea bay', () => {
  const s = launched();
  assert.equal(code(() => core.addThread(s, { title: 'Shiny thing', lane: 'work' }, NOW)), 'USE_IDEA_BAY');
});

// ---------- one live thread per lane ----------
test('a parked thread can go live when its lane is free', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  assert.equal(s.threads[id].status, 'live');
});

test('a second thread cannot go live in a lane that already has one', () => {
  const s = launched();
  const a = withThread(s);
  const b = withThread(s, { title: 'Mark assessments' });
  core.goLive(s, a);
  assert.equal(code(() => core.goLive(s, b)), 'LANE_BUSY');
  assert.equal(s.threads[b].status, 'parked');
});

test('threads in different lanes can each be live', () => {
  const s = launched();
  const a = withThread(s, { lane: 'work' });
  const b = withThread(s, { lane: 'life', title: 'Renew the passport' });
  core.goLive(s, a);
  core.goLive(s, b);
  assert.equal(core.liveIn(s, 'work').id, a);
  assert.equal(core.liveIn(s, 'life').id, b);
  assert.equal(core.liveIn(s, 'career'), null);
});

// ---------- parking needs a resume note ----------
test('parking a live thread without a resume note is refused', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  assert.equal(code(() => core.park(s, id, '   ')), 'NEED_RESUME_NOTE');
  assert.equal(s.threads[id].status, 'live');
});

test('parking with a resume note frees the lane and keeps the note', () => {
  const s = launched();
  const a = withThread(s);
  const b = withThread(s, { title: 'Mark assessments' });
  core.goLive(s, a);
  core.park(s, a, 'Stopped at slide 12; next: demo cell');
  assert.equal(s.threads[a].status, 'parked');
  assert.equal(s.threads[a].resumeNote, 'Stopped at slide 12; next: demo cell');
  core.goLive(s, b);
  assert.equal(s.threads[b].status, 'live');
});

test('swap parks the live thread and makes another live in one step', () => {
  const s = launched();
  const a = withThread(s);
  const b = withThread(s, { title: 'Mark assessments' });
  core.goLive(s, a);
  assert.equal(code(() => core.swap(s, a, '', b)), 'NEED_RESUME_NOTE');
  assert.equal(s.threads[a].status, 'live');
  core.swap(s, a, 'Resume at cell 4', b);
  assert.equal(s.threads[a].status, 'parked');
  assert.equal(s.threads[b].status, 'live');
});

// ---------- idea bay ----------
test('a captured idea is locked for exactly 3 days', () => {
  const s = launched();
  const { id } = core.captureIdea(s, { title: 'Build a focus app' }, NOW);
  assert.equal(s.threads[id].kind, 'idea');
  assert.equal(core.ideaUnlocked(s.threads[id], NOW + 3 * DAY - 1), false);
  assert.equal(core.ideaUnlocked(s.threads[id], NOW + 3 * DAY), true);
});

test('a locked idea cannot be promoted; an unlocked one becomes a parked thread', () => {
  const s = launched();
  const { id } = core.captureIdea(s, { title: 'Learn Rust' }, NOW);
  const fields = { lane: 'learning', impact: 2, effort: 'L' };
  assert.equal(code(() => core.promoteIdea(s, id, fields, NOW + DAY)), 'LOCKED');
  core.promoteIdea(s, id, fields, NOW + 3 * DAY);
  assert.equal(s.threads[id].kind, 'thread');
  assert.equal(s.threads[id].status, 'parked');
  assert.equal(s.threads[id].lane, 'learning');
});

test('an external demand skips the lock only when it has a deadline', () => {
  const s = launched();
  assert.equal(code(() => core.captureIdea(s, { title: 'Cover a colleague on Friday', external: true }, NOW)), 'NEED_DEADLINE');
  const { id } = core.captureIdea(s, { title: 'Cover a colleague on Friday', external: true, deadline: '2026-12-26' }, NOW);
  assert.equal(core.ideaUnlocked(s.threads[id], NOW), true);
});

// ---------- ranking ----------
test('score follows the PRD formula and exposes its parts', () => {
  const s = launched();
  // importance 4 -> 8; deadline in 5 days -> 6; half done -> 2; size M -> /1.5  => 16/1.5 = 10.7
  const a = withThread(s, { impact: 4, effort: 'M', deadline: '2026-12-29', progress: 50 });
  const r = core.score(s.threads[a], NOW);
  assert.equal(r.score, 10.7);
  assert.deepEqual(r.parts, { importance: 8, deadline: 6, finish: 2, size: 1.5 });
  // importance 5 -> 10; no deadline; not started; size S -> /1 => 10
  const b = withThread(s, { impact: 5, effort: 'S' });
  assert.equal(core.score(s.threads[b], NOW).score, 10);
  // importance 3 -> 6; due today -> 10; size L -> /2.2 => 7.3
  const c = withThread(s, { impact: 3, effort: 'L', deadline: '2026-12-24' });
  assert.equal(core.score(s.threads[c], NOW).score, 7.3);
});

test('deadline pressure steps: overdue 10, 3 days 8, 7 days 6, 14 days 4, 30 days 2, later 1, none 0', () => {
  const s = launched();
  const p = (deadline) => core.score(s.threads[withThread(s, { deadline })], NOW).parts.deadline;
  assert.equal(p('2026-12-20'), 10);
  assert.equal(p('2026-12-27'), 8);
  assert.equal(p('2026-12-31'), 6);
  assert.equal(p('2027-01-07'), 4);
  assert.equal(p('2027-01-23'), 2);
  assert.equal(p('2027-03-01'), 1);
  assert.equal(p(''), 0);
});

test('a lane ranks its parked threads by score, highest first', () => {
  const s = launched();
  const low = withThread(s, { title: 'low', impact: 1, effort: 'L' });   // 2/2.2 = 0.9
  const high = withThread(s, { title: 'high', impact: 5, effort: 'S' }); // 10
  const mid = withThread(s, { title: 'mid', impact: 3, effort: 'M' });   // 4
  const other = withThread(s, { title: 'other lane', lane: 'life', impact: 5, effort: 'S' });
  assert.deepEqual(core.rankLane(s, 'work', NOW).map((r) => r.thread.id), [high, mid, low]);
  assert.ok(!core.rankLane(s, 'work', NOW).some((r) => r.thread.id === other));
});

// ---------- focus sessions and XP ----------
test('a focus session on a live thread earns 1 XP per minute and logs the minutes', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  core.logSession(s, id, 50, NOW);
  assert.equal(s.meta.xp, 50);
  assert.equal(s.threads[id].focusMin, 50);
  assert.equal(s.meta.days['2026-12-24'].min, 50);
});

test('a session cannot be logged on a thread that is not live', () => {
  const s = launched();
  const id = withThread(s);
  assert.equal(code(() => core.logSession(s, id, 25, NOW)), 'NOT_LIVE');
  assert.equal(s.meta.xp, 0);
});

test('capturing ideas, parking and opening the app award nothing', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  core.captureIdea(s, { title: 'Shiny' }, NOW);
  core.park(s, id, 'note');
  assert.equal(s.meta.xp, 0);
});

test('finishing a live thread awards 60 + 20 x importance + size bonus and frees the lane', () => {
  const s = launched();
  const id = withThread(s, { impact: 4, effort: 'M' }); // 60 + 80 + 40 = 180
  core.goLive(s, id);
  const out = core.finishThread(s, id, NOW);
  assert.equal(s.meta.xp, 180);
  assert.equal(s.threads[id].status, 'done');
  assert.equal(core.liveIn(s, 'work'), null);
  assert.ok(out.events.some((e) => e.type === 'stage'));
});

test('only a live thread can be finished; dropping gives no reward', () => {
  const s = launched();
  const id = withThread(s);
  assert.equal(code(() => core.finishThread(s, id, NOW)), 'NOT_LIVE');
  core.dropThread(s, id, NOW);
  assert.equal(s.threads[id].status, 'dropped');
  assert.equal(s.meta.xp, 0);
});

test('levels start at 1 and need 120 x (level-1) squared XP', () => {
  assert.equal(core.level(0).level, 1);
  assert.equal(core.level(119).level, 1);
  assert.equal(core.level(120).level, 2);
  assert.equal(core.level(480).level, 3);
  assert.equal(core.level(1080).level, 4);
  assert.deepEqual(core.level(300), { level: 2, into: 180, need: 360, floor: 120, next: 480 });
});

test('crossing a level threshold reports a level event', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  assert.equal(core.logSession(s, id, 90, NOW).events.some((e) => e.type === 'level'), false);
  const out = core.logSession(s, id, 50, NOW); // 140 XP -> level 2
  assert.deepEqual(out.events.find((e) => e.type === 'level'), { type: 'level', level: 2 });
});

// ---------- weekly headline ----------
test('threads finished this week counts Monday to Sunday', () => {
  const s = launched();
  const finishOn = (iso) => { const id = withThread(s); core.goLive(s, id); core.finishThread(s, id, at(iso)); };
  finishOn('2026-12-20T12:00:00'); // Sunday: previous week
  finishOn('2026-12-21T09:00:00'); // Monday
  finishOn('2026-12-23T18:00:00'); // Wednesday
  assert.equal(core.finishedThisWeek(s, NOW), 2);
  assert.deepEqual(core.weeklyHistory(s, NOW, 4), [0, 0, 1, 2]);
});

// ---------- streak ----------
function activeDays(s, isoDays) { for (const d of isoDays) s.meta.days[d] = { min: 25, ok: true }; }

test('streak counts consecutive active days; today not yet done does not break it', () => {
  const s = launched();
  activeDays(s, ['2026-12-21', '2026-12-22', '2026-12-23']);
  assert.deepEqual(core.streak(s.meta, NOW), { count: 3, kits: 0, todayDone: false });
});

test('a session under 10 minutes does not count for the streak', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  core.logSession(s, id, 9, NOW);
  assert.equal(core.streak(s.meta, NOW).count, 0);
  core.logSession(s, id, 10, NOW);
  assert.deepEqual(core.streak(s.meta, NOW), { count: 1, kits: 0, todayDone: true });
});

test('planned rest days neither break nor extend the streak', () => {
  const s = launched();
  s.meta.settings.restDays = [0]; // Sunday
  activeDays(s, ['2026-12-17', '2026-12-18', '2026-12-19', /* Sun 20 rest */ '2026-12-21']);
  s.meta.days['2026-12-22'] = { min: 30, ok: true };
  s.meta.days['2026-12-23'] = { min: 30, ok: true };
  assert.equal(core.streak(s.meta, NOW).count, 6);
});

test('every 7 streak days earn a puncture kit (max 2) that absorbs one missed day', () => {
  const s = launched();
  activeDays(s, ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
  assert.deepEqual(core.streak(s.meta, at('2026-12-08T09:00:00')), { count: 7, kits: 1, todayDone: false });
  // 8 Dec missed: kit used. 9 Dec active: 8. 10 Dec missed with no kit: reset. 11 Dec active: 1.
  activeDays(s, ['2026-12-09', '2026-12-11']);
  assert.deepEqual(core.streak(s.meta, at('2026-12-09T20:00:00')), { count: 8, kits: 0, todayDone: true });
  assert.deepEqual(core.streak(s.meta, at('2026-12-12T09:00:00')), { count: 1, kits: 0, todayDone: false });
});

// ---------- voyage ----------
test('the voyage starts at the gate of the first system with 6 unridden stages', () => {
  const v = core.voyage(core.newState().meta);
  assert.equal(v.systemIndex, 0);
  assert.equal(v.position, 0);
  assert.equal(v.stages.length, 6);
  assert.ok(v.stages.every((st) => st.done === false));
});

test('focus minutes move the ship along the leg but never past 90% of it', () => {
  const s = launched();
  const id = withThread(s);
  core.goLive(s, id);
  core.logSession(s, id, 150, NOW); // 150 of 300 minutes
  assert.equal(core.voyage(s.meta).position, 0.5);
  core.logSession(s, id, 600, NOW);
  assert.equal(core.voyage(s.meta).position, 0.9);
});

test('finishing reaches the next planet; size sets the stage type; leg progress resets', () => {
  const s = launched();
  const id = withThread(s, { effort: 'L', lane: 'career' });
  core.goLive(s, id);
  core.logSession(s, id, 150, NOW);
  core.finishThread(s, id, NOW);
  const v = core.voyage(s.meta);
  assert.equal(v.position, 1);
  assert.deepEqual(v.stages[0], { done: true, type: 'mountain', lane: 'career', title: 'Write the workshop', at: NOW });
  assert.equal(v.stages[1].done, false);
});

test('the sixth finish wins the tour and the voyage moves to the next system', () => {
  const s = launched();
  let last;
  for (let i = 0; i < 6; i++) { const id = withThread(s, { effort: 'S' }); core.goLive(s, id); last = core.finishThread(s, id, NOW); }
  assert.ok(last.events.some((e) => e.type === 'tour'));
  const v = core.voyage(s.meta);
  assert.equal(v.systemIndex, 1);
  assert.equal(v.position, 0);
  assert.ok(v.stages.every((st) => !st.done));
});

test('jersey points: sprint stages count for green, mountain stages for polka', () => {
  const s = launched();
  for (const effort of ['S', 'S', 'L', 'M']) { const id = withThread(s, { effort }); core.goLive(s, id); core.finishThread(s, id, NOW); }
  assert.deepEqual(core.jerseys(s.meta), { green: 2, polka: 1, stages: 4, tours: 0 });
});

// ---------- unlocks ----------
test('unlocks open by level and everything at level 1 is available from the start', () => {
  const open = (lvl) => core.unlocks(lvl).filter((u) => u.open).map((u) => u.id);
  assert.ok(open(1).includes('brown'));
  assert.ok(open(1).includes('yellow'));
  assert.ok(!open(1).includes('rain'));
  assert.ok(open(2).includes('rain'));
});

// ---------- v2: a planet can say what won it ----------
test('each stage win records the thread title and time, newest last', () => {
  const s = launched();
  const a = withThread(s, { title: 'First one', effort: 'S' }); core.goLive(s, a); core.finishThread(s, a, NOW - 5000);
  const b = withThread(s, { title: 'Second one', effort: 'M', lane: 'life' }); core.goLive(s, b); core.finishThread(s, b, NOW);
  assert.deepEqual(core.voyage(s.meta).stages.slice(0, 2).map((st) => [st.title, st.at, st.type]), [['First one', NOW - 5000, 'sprint'], ['Second one', NOW, 'hilly']]);
});

test('stage wins saved before v2 (no title) still draw', () => {
  const s = launched();
  s.meta.stagesWon = 1; s.meta.stageLog = [{ type: 'sprint', lane: 'work', at: NOW }];
  assert.deepEqual(core.voyage(s.meta).stages[0], { done: true, type: 'sprint', lane: 'work', title: '', at: NOW });
});

test('the voyage state just before a finish can be rebuilt for the stage-win film', () => {
  const s = launched();
  const id = withThread(s, { effort: 'S' }); core.goLive(s, id); core.logSession(s, id, 150, NOW);
  const before = core.voyage(s.meta);
  core.finishThread(s, id, NOW);
  const after = core.voyage(s.meta);
  assert.equal(before.position, 0.5);
  assert.equal(after.position, 1);
  assert.equal(after.stages[0].done, true);
});

// ---------- v2.2: four solar systems, then the voyage begins again ----------
function finishMany(s, n) { for (let i = 0; i < n; i++) { const id = withThread(s, { effort: 'S' }); core.goLive(s, id); core.finishThread(s, id, NOW); } }

test('each tour of six moves to the next of four systems', () => {
  const s = launched();
  const seen = [];
  for (let tour = 0; tour < 4; tour++) { seen.push([core.voyage(s.meta).systemIndex, core.voyage(s.meta).lap]); finishMany(s, 6); }
  assert.deepEqual(seen, [[0, 0], [1, 0], [2, 0], [3, 0]]);
});

test('after the fourth system the voyage is complete and a new one starts at the first', () => {
  const s = launched();
  finishMany(s, 23);
  const id = withThread(s); core.goLive(s, id);
  const out = core.finishThread(s, id, NOW);
  assert.ok(out.events.some((e) => e.type === 'tour'));
  assert.deepEqual(out.events.find((e) => e.type === 'voyage'), { type: 'voyage', voyage: 1 });
  const v = core.voyage(s.meta);
  assert.deepEqual([v.systemIndex, v.lap, v.position], [0, 1, 0]);
});

test('the second system is the gas giants, and there are exactly four themes', () => {
  assert.equal(core.SYSTEMS.length, 4);
  assert.equal(core.SYSTEMS[1].theme, 'gas giants');
  assert.equal(core.tourName(1), core.SYSTEMS[1].name);
  assert.equal(core.tourName(5), core.SYSTEMS[1].name);
});
