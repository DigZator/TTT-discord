// Phase 3: pause and resume. Nothing fires while paused. Resume either SHIFTS the current cycle later by the part of the pause
// that landed on it (the shift ends with that cycle's window close) or SKIPS: the Host is asked which missed events to perform. Default schedule: window 6-8 PM, opening reminder 5:40, jury
// reminder 5:35, tally 5:50, closing reminder 7:50, penalty 8:00, map release 8:00 PM.
import './strict.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { findGaps } from '../src/replay/reducer.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {}, saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });

async function make(n = 3) {
  const posts = [];
  const e = new Engine(store(), { tz: TZ, announce: async (t, o = {}) => { posts.push({ t, ch: o.channel ?? 'killfeed' }); }, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`);
  return { e, posts };
}
// An active game: map opened Mon 9 PM, first window Tue 6 PM (no AP), then a tick at Tue 6:00:05 PM.
async function active() {
  at('2026-12-07T21:00:00');
  const ctx = await make(); await ctx.e.start({});
  at('2026-12-08T18:00:05'); await ctx.e.tick();
  assert.equal(ctx.e.state.status, 'active');
  return ctx;
}
const hearts = (e) => [...e.players.values()].map((p) => p.hearts);
const ap = (e, id = 'u1') => e.players.get(id).ap;
const evs = (e, type) => e.events.filter((x) => x.type === type);

test('nothing scheduled fires while paused: reminders, tally, AP grant, window open and close, penalty', async () => {
  const { e, posts } = await active();
  at('2026-12-08T19:55:00'); await e.pause();
  const n = e.events.length, p = posts.length;
  for (const t of ['19:59:00', '20:00:05', '23:00:00', '17:51:00', '18:00:05']) { at(`2026-12-${t < '19' ? '09' : '08'}T${t}`); await e.tick(); }
  assert.equal(e.events.length, n, 'no event recorded while paused');
  assert.equal(posts.length, p, 'nothing announced while paused');
  assert.deepEqual(hearts(e), [3, 3, 3]); assert.equal(ap(e), 2);
  assert.match((await e.pass('u1')).msg, /paused/);
});

test('pause first runs whatever was already due, so the freeze never swallows it', async () => {
  const { e } = await active();
  at('2026-12-09T18:00:03'); // the daily AP grant is due, the 5-second tick has not run yet
  assert.equal(ap(e), 2);
  await e.pause();
  assert.equal(ap(e), 3, 'AP granted before the freeze');
  assert.equal(e.state.paused, true);
});

test('invalid mode is rejected and resume needs a pause', async () => {
  const { e } = await active();
  assert.equal((await e.resume()).ok, false);
  await e.pause();
  const r = await e.resume({ mode: 'catch-up' }); assert.equal(r.ok, false); assert.match(r.msg, /shift or skip/);
  assert.equal(e.state.paused, true, 'still paused after a rejected resume');
});

test('SHIFT, paused inside the window (6:30 to 9:00 PM): the rest of the window moves 2.5 h later', async () => {
  const { e, posts } = await active();
  at('2026-12-08T18:30:00'); await e.pause();
  at('2026-12-08T21:00:00'); assert.ok((await e.resume()).ok);
  assert.equal(e.shiftMs(), 150 * 60000);
  assert.equal(e.inWindow(), true, 'players get back the 90 minutes that were left');
  assert.equal(e.windowText(), '8:30–10:30 PM');
  assert.ok((await e.pass('u1')).ok);
  at('2026-12-08T22:20:05'); await e.tick(); // closing reminder, 10 min before the shifted close
  assert.ok(posts.some((x) => /closes in 10 minutes/.test(x.t) && x.t.includes(`<t:${Math.floor(DateTime.fromISO('2026-12-08T22:30:00', { zone: TZ }).toSeconds())}:t>`)));
  assert.deepEqual(hearts(e), [3, 3, 3], 'no penalty yet');
  at('2026-12-08T22:30:05'); await e.tick();
  assert.deepEqual(hearts(e), [3, 2, 2], 'penalty at the shifted close: only the tanks that did nothing lose a heart');
  assert.equal(e.inWindow(), false);
});


test('SKIP, paused inside the window (6:30 to 9:00 PM): nothing to ask; the closing events run at once', async () => {
  const { e } = await active();
  assert.ok((await e.pass('u1')).ok); // u1 acted before the pause, the others did not
  at('2026-12-08T18:30:00'); await e.pause();
  at('2026-12-08T21:00:00');
  const plan = e.resumePlan(); assert.deepEqual(plan.items, [], 'the opening already happened before the pause: nothing to decide');
  assert.equal(plan.closing.length, 1);
  assert.ok((await e.resume({ mode: 'skip' })).ok);
  assert.equal(e.shiftMs(), 0); assert.equal(e.inWindow(), false);
  assert.match((await e.pass('u1')).msg, /Outside the operation window/);
  assert.deepEqual(hearts(e), [3, 2, 2], 'the window closed at once: only the tanks that did nothing lose a heart');
  const res = evs(e, 'game.resume').at(-1);
  assert.equal(res.mode, 'skip'); assert.deepEqual(res.skipped, ['remind_close']); assert.deepEqual(res.closed, ['penalty']); assert.deepEqual(res.performed, []);
  const runs = e.events.filter((x) => x.type === 'sched.run' && ['pause', 'resume'].includes(x.reason));
  assert.deepEqual(runs.map((x) => [x.name, x.reason]), [['remind_close', 'pause'], ['penalty', 'resume']]);
  at('2026-12-09T18:00:05'); await e.tick(); // the next day runs on the original clock
  assert.equal(e.inWindow(), true); assert.equal(ap(e), 3); assert.ok((await e.pass('u1')).ok);
});

test('SHIFT, paused inside the window: the shift ends with that window; tomorrow is on the normal schedule', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T21:00:00'); await e.resume();
  assert.equal(e.shiftMs(), 150 * 60000);
  assert.ok((await e.pass('u1')).ok);
  at('2026-12-08T22:30:05'); await e.tick(); // the shifted close
  assert.equal(e.shiftMs(), 0, 'the shift is over');
  const end = evs(e, 'sched.run').find((x) => x.name === 'shift_end'); assert.ok(end); assert.equal(end.state.shiftMs, 0);
  assert.equal(e.sch.windowStart, '18:00'); assert.equal(e.windowText(), '6:00–8:00 PM');
  at('2026-12-09T17:59:00'); await e.tick(); assert.equal(ap(e), 2, 'no grant before the normal 6 PM');
  at('2026-12-09T18:00:05'); await e.tick(); assert.equal(ap(e), 3, 'tomorrow the grant is at 6 PM, not 8:30 PM');
  assert.equal(e.inWindow(), true); assert.equal(e.windowText(), '6:00–8:00 PM');
  assert.equal(evs(e, 'ap.daily').at(-1).key, 'daily:2026-12-09');
  assert.deepEqual(findGaps(e.events).gaps, []);
});

test('SKIP, paused across the 8 PM close: the window closes at once with its penalty', async () => {
  const { e } = await active();
  at('2026-12-08T19:30:00'); await e.pause();
  at('2026-12-08T21:00:00'); await e.resume({ mode: 'skip' }); await e.tick();
  assert.deepEqual(hearts(e), [2, 2, 2], 'a window that was open that day is closed with its penalty');
  assert.deepEqual(evs(e, 'game.resume').at(-1).closed, ['penalty']);
});

test('SHIFT, paused across a daily AP grant (Wed 5 PM to 6:30 PM): only the time inside the cycle is given back', async () => {
  const { e } = await active();
  at('2026-12-09T17:00:00'); await e.tick(); await e.pause();
  const before = ap(e);
  at('2026-12-09T18:30:00'); await e.resume(); assert.equal(e.shiftMs(), 30 * 60000, 'the pause ate 30 min of the cycle (6:00 to 6:30)');
  await e.tick();
  assert.equal(ap(e), before + 1, 'the grant is due at the moment of resume');
  assert.equal(e.inWindow(), true); assert.equal(e.state.round, 2); assert.equal(e.windowText(), '6:30–8:30 PM');
  at('2026-12-09T20:30:05'); await e.tick(); assert.equal(e.shiftMs(), 0);
  at('2026-12-10T18:00:05'); await e.tick(); assert.equal(ap(e), before + 2, 'Thursday is on the normal clock');
});

test('SKIP, paused across a daily AP grant: the Host is asked; declining drops the grant, the window and the penalty', async () => {
  const { e } = await active();
  at('2026-12-09T17:00:00'); await e.tick(); await e.pause();
  const before = ap(e), round = e.state.round;
  at('2026-12-09T18:30:00');
  const plan = e.resumePlan();
  assert.deepEqual(plan.items.map((x) => x.id), ['tally:2026-12-09', 'daily:2026-12-09']);
  assert.match(plan.items[1].label, /open the operation window and grant AP/);
  assert.equal((await e.resume({ mode: 'skip', perform: ['nonsense'] })).ok, false); assert.equal(e.state.paused, true, 'a rejected choice changes nothing');
  assert.ok((await e.resume({ mode: 'skip' })).ok); await e.tick();
  assert.equal(ap(e), before); assert.equal(e.state.round, round);
  assert.equal(e.state.skipDay, '2026-12-09'); assert.equal(e.inWindow(), false, 'the window never opens that day');
  assert.match((await e.pass('u1')).msg, /Outside the operation window/);
  const res = evs(e, 'game.resume').at(-1); assert.deepEqual(res.performed, []); assert.deepEqual(res.skipped, ['remind_jury', 'remind_open', 'tally', 'daily']);
  assert.equal(e.state.voteOpen, false, 'voting stopped');
  assert.equal(evs(e, 'jury.round').at(-1).skipped, true);
  assert.equal(e.keys.has('daily:2026-12-09'), false, 'a dropped event is not marked as applied');
  const h = hearts(e); at('2026-12-09T20:00:05'); await e.tick();
  assert.deepEqual(hearts(e), h, 'no window that day, so no penalty');
  assert.equal(evs(e, 'penalty').at(-1).skipped, true);
  at('2026-12-10T18:00:05'); await e.tick(); assert.equal(ap(e), before + 1, 'the next day is normal'); assert.equal(e.inWindow(), true); assert.equal(e.state.round, round + 1);
  assert.equal(e.state.voteOpen, true);
});

test('SKIP, performing the window opening: AP is granted and the window opens now; the penalty comes at 8 PM as usual', async () => {
  const { e } = await active();
  at('2026-12-09T17:00:00'); await e.tick(); await e.pause();
  const before = ap(e);
  at('2026-12-09T18:30:00'); assert.ok((await e.resume({ mode: 'skip', perform: ['daily:2026-12-09'] })).ok);
  assert.equal(ap(e), before + 1); assert.equal(e.state.round, 2); assert.equal(e.inWindow(), true); assert.equal(e.state.skipDay, null);
  assert.ok((await e.pass('u1')).ok);
  const res = evs(e, 'game.resume').at(-1); assert.deepEqual(res.performed, ['daily:2026-12-09']); assert.deepEqual(res.skipped, ['remind_jury', 'remind_open', 'tally']);
  assert.equal(evs(e, 'sched.run').find((x) => x.name === 'daily' && x.reason === 'resume').lateMin, 30);
  at('2026-12-09T20:00:05'); await e.tick(); assert.deepEqual(hearts(e), [3, 2, 2], 'a normal penalty for the window that was held');
  assert.equal(evs(e, 'ap.daily').at(-1).key, 'daily:2026-12-09');
});

test('SKIP and the jury: counting the tally is optional; voting stops either way', async () => {
  const mk = async () => {
    const ctx = await make(6);
    at('2026-12-07T21:00:00'); await ctx.e.start({}); at('2026-12-08T18:00:05'); await ctx.e.tick();
    for (const id of ['u3', 'u4', 'u5', 'u6']) await ctx.e.adminEliminate(id);
    for (const id of ['u3', 'u4', 'u5']) assert.ok((await ctx.e.vote(id, 'u1')).ok); // 3 votes: 1 bonus AP
    at('2026-12-09T17:00:00'); await ctx.e.tick(); await ctx.e.pause(); at('2026-12-09T18:30:00');
    return ctx.e;
  };
  // tally counted, window opened: the bonus arrives with the AP
  let e = await mk(); let a1 = ap(e);
  assert.ok((await e.resume({ mode: 'skip', perform: ['tally:2026-12-09', 'daily:2026-12-09'] })).ok);
  assert.equal(ap(e), a1 + 2); assert.equal(evs(e, 'jury.round').at(-1).skipped, undefined);
  // tally skipped, window opened: no bonus, the votes are discarded
  e = await mk(); a1 = ap(e);
  assert.ok((await e.resume({ mode: 'skip', perform: ['daily:2026-12-09'] })).ok);
  assert.equal(ap(e), a1 + 1, 'no jury bonus'); const r = evs(e, 'jury.round').at(-1); assert.equal(r.skipped, true); assert.deepEqual(r.bonus, {});
  assert.equal(r.votes.u3, 'u1', 'the discarded votes stay in the record');
  // tally counted, window skipped: the bonus waits for the next window
  e = await mk(); a1 = ap(e);
  assert.ok((await e.resume({ mode: 'skip', perform: ['tally:2026-12-09'] })).ok);
  assert.equal(ap(e), a1); assert.deepEqual(e.state.pendingBonus, { u1: 1 }); assert.equal(e.state.voteOpen, false);
  at('2026-12-10T17:50:05'); await e.tick(); assert.equal(evs(e, 'jury.round').length, 1, 'the same votes are not counted a second time');
  at('2026-12-10T18:00:05'); await e.tick(); assert.equal(ap(e), a1 + 2, 'the bonus arrives with the next grant');
});

test('SKIP, AP only: when the window already closed, the daily AP can still be granted but the window stays shut', async () => {
  const { e } = await active();
  at('2026-12-09T17:00:00'); await e.tick(); await e.pause(); const before = ap(e);
  at('2026-12-09T21:00:00'); const plan = e.resumePlan();
  assert.match(plan.items.find((x) => x.name === 'daily').label, /grant the daily AP/);
  assert.ok((await e.resume({ mode: 'skip', perform: ['daily:2026-12-09'] })).ok);
  assert.equal(ap(e), before + 1); assert.equal(e.inWindow(), false);
  const h = hearts(e); await e.tick(); assert.deepEqual(hearts(e), h, 'nobody could act, so nobody is penalised');
  assert.equal(evs(e, 'game.resume').at(-1).closed.length, 0);
});

test('a shift that swallows the next day (26.5 h) drops that cycle and records it', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-09T21:00:00'); await e.resume();
  assert.equal(e.shiftMs(), 26.5 * 3600e3); assert.equal(e.inWindow(), true);
  const before = ap(e);
  at('2026-12-10T10:30:05'); await e.tick();
  assert.equal(e.shiftMs(), 0); assert.equal(ap(e), before, 'Wednesday\'s cycle fell inside the shifted one');
  const dropped = e.events.filter((x) => x.type === 'sched.run' && x.reason === 'shift' && x.name !== 'shift_end');
  assert.deepEqual(dropped.map((x) => x.name), ['remind_jury', 'remind_open', 'tally', 'daily', 'remind_close', 'penalty']);
  at('2026-12-10T18:00:05'); await e.tick(); assert.equal(ap(e), before + 1);
});

test('pause before the window with nothing inside it: both modes change nothing', async () => {
  const a = await active(); at('2026-12-09T15:00:00'); await a.e.tick(); await a.e.pause();
  at('2026-12-09T15:30:00'); await a.e.resume();
  assert.equal(a.e.shiftMs(), 0); assert.equal(a.e.windowText(), '6:00–8:00 PM', 'the pause ended before the cycle began');
  at('2026-12-09T18:00:05'); await a.e.tick(); assert.equal(ap(a.e), 3);

  const b = await active(); at('2026-12-09T15:00:00'); await b.e.tick(); await b.e.pause();
  at('2026-12-09T15:30:00'); assert.deepEqual(b.e.resumePlan().items, []); await b.e.resume({ mode: 'skip' });
  assert.equal(b.e.windowText(), '6:00–8:00 PM'); assert.equal(b.e.events.filter((x) => x.reason === 'pause').length, 0);
  at('2026-12-09T18:00:05'); await b.e.tick(); assert.equal(ap(b.e), 3);
});

test('map release inside a pause (game scheduled): shift releases it at resume, skip too; the first window keeps its time', async () => {
  for (const mode of ['shift', 'skip']) {
    at('2026-12-07T15:00:00'); const a = await make(); await a.e.start({}); assert.equal(a.e.state.status, 'scheduled');
    at('2026-12-07T19:00:00'); await a.e.pause();
    at('2026-12-07T22:00:00'); await a.e.resume({ mode }); await a.e.tick();
    assert.equal(a.e.state.status, 'briefing', mode);
    assert.equal(a.e.nextEventTime().setZone(TZ).toFormat('ccc HH:mm'), 'Tue 18:00', 'the daily cycle is not shifted');
  }
  at('2026-12-07T15:00:00'); const b = await make(); await b.e.start({});
  at('2026-12-07T19:00:00'); await b.e.pause();
  at('2026-12-07T19:30:00'); await b.e.resume(); await b.e.tick();
  assert.equal(b.e.state.status, 'scheduled', 'the pause ended before 8 PM: nothing moved');
  at('2026-12-07T20:00:05'); await b.e.tick(); assert.equal(b.e.state.status, 'briefing');
});

test('first window inside a pause (briefing), SHIFT: the window starts at resume and keeps its two hours; tomorrow is normal', async () => {
  at('2026-12-07T21:00:00'); const a = await make(); await a.e.start({}); assert.equal(a.e.state.status, 'briefing');
  at('2026-12-08T10:00:00'); await a.e.pause();
  at('2026-12-08T19:00:00'); await a.e.resume(); await a.e.tick();
  assert.equal(a.e.state.status, 'active', 'the first window was due 6 PM; it opens at 7 PM, one pause-hour late');
  assert.equal(a.e.windowText(), '7:00–9:00 PM'); assert.equal(a.e.inWindow(), true); assert.ok((await a.e.pass('u1')).ok);
  at('2026-12-08T21:00:05'); await a.e.tick(); assert.deepEqual(hearts(a.e), [3, 2, 2]); assert.equal(a.e.shiftMs(), 0);
  at('2026-12-09T18:00:05'); await a.e.tick(); assert.equal(ap(a.e), 3, 'the next grant is at the normal 6 PM');
});

test('first window inside a pause (briefing), SKIP: the Host decides whether it opens now', async () => {
  const mk = async () => { at('2026-12-07T21:00:00'); const c = await make(); await c.e.start({}); at('2026-12-08T10:00:00'); await c.e.pause(); at('2026-12-08T19:00:00'); return c.e; };
  let e = await mk(); const plan = e.resumePlan();
  assert.deepEqual(plan.items.map((x) => x.id), ['activate:2026-12-08']);
  assert.ok((await e.resume({ mode: 'skip', perform: ['activate:2026-12-08'] })).ok);
  assert.equal(e.state.status, 'active'); assert.equal(e.inWindow(), true); assert.ok((await e.pass('u1')).ok); assert.equal(ap(e), 2, 'no AP for the first window');

  e = await mk(); assert.ok((await e.resume({ mode: 'skip' })).ok);
  assert.equal(e.state.status, 'active', 'dashboards go live anyway'); assert.equal(e.inWindow(), false);
  const h = hearts(e); at('2026-12-08T20:00:05'); await e.tick(); assert.deepEqual(hearts(e), h, 'no window, no penalty');
  at('2026-12-09T18:00:05'); await e.tick(); assert.equal(ap(e), 3); assert.equal(e.inWindow(), true);

  e = await mk(); at('2026-12-08T21:00:00'); assert.deepEqual(e.resumePlan().items, [], 'the first window is already over: nothing to decide');
});

test('editing the schedule during a shift changes the permanent schedule and leaves the current shift alone', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T21:00:00'); await e.resume();
  assert.equal(e.effectiveSch().windowStart, '20:30'); assert.equal(e.sch.windowStart, '18:00');
  const next = e.nextEventTime().toMillis();
  assert.ok((await e.setSchedule({ remindJury: 20 }, { confirmed: true })).ok);
  assert.equal(e.shiftMs(), 150 * 60000, 'today is still shifted'); assert.equal(e.sch.windowStart, '18:00', 'tomorrow is not');
  assert.equal(e.windowText(), '8:30–10:30 PM'); assert.equal(e.inWindow(), true);
  assert.equal(e.nextEventTime().toMillis(), next, 'the next event did not move');
  assert.equal(evs(e, 'schedule.change').at(-1).clearedShiftMs, undefined);
  at('2026-12-08T22:30:05'); await e.tick(); assert.equal(e.shiftMs(), 0); assert.equal(e.windowText(), '6:00–8:00 PM');
});

test('SHIFT, paused inside the window (6:30 to 9:00 PM): the rest of the window moves 2.5 h later', async () => {
  const { e, posts } = await active();
  at('2026-12-08T18:30:00'); await e.pause();
  at('2026-12-08T21:00:00'); assert.ok((await e.resume()).ok);
  assert.equal(e.shiftMs(), 150 * 60000);
  assert.equal(e.inWindow(), true, 'players get back the 90 minutes that were left');
  assert.equal(e.windowText(), '8:30–10:30 PM');
  assert.ok((await e.pass('u1')).ok);
  at('2026-12-08T22:20:05'); await e.tick(); // closing reminder, 10 min before the shifted close
  assert.ok(posts.some((x) => /closes in 10 minutes/.test(x.t) && x.t.includes(`<t:${Math.floor(DateTime.fromISO('2026-12-08T22:30:00', { zone: TZ }).toSeconds())}:t>`)));
  assert.deepEqual(hearts(e), [3, 3, 3], 'no penalty yet');
  at('2026-12-08T22:30:05'); await e.tick();
  assert.deepEqual(hearts(e), [3, 2, 2], 'penalty at the shifted close: only the tanks that did nothing lose a heart');
  assert.equal(e.inWindow(), false);
});

test('SHIFT, paused across the 8 PM close (7:30 to 9:00 PM): the penalty fires at 9:30 PM', async () => {
  const { e } = await active();
  at('2026-12-08T19:30:00'); await e.pause();
  at('2026-12-08T21:00:00'); await e.resume();
  at('2026-12-08T21:25:00'); await e.tick(); assert.deepEqual(hearts(e), [3, 3, 3]);
  assert.equal(e.inWindow(), true);
  at('2026-12-08T21:30:05'); await e.tick(); assert.deepEqual(hearts(e), [2, 2, 2]);
});

test('two shifted pauses add up; the events carry the pause, the mode and the new shift', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T19:00:00'); await e.resume();
  at('2026-12-08T19:10:00'); await e.pause(); at('2026-12-08T19:40:00'); await e.resume();
  assert.equal(e.shiftMs(), 60 * 60000);
  const [r1, r2] = evs(e, 'game.resume');
  assert.deepEqual([r1.mode, r1.minutes, r1.shiftMs, r1.state.shiftMs], ['shift', 30, 30 * 60000, 30 * 60000]);
  assert.deepEqual([r2.mode, r2.minutes, r2.shiftMs, r2.state.shiftMs], ['shift', 30, 30 * 60000, 60 * 60000]);
  assert.deepEqual(evs(e, 'game.pause').map((x) => x.status), ['active', 'active']);
  assert.deepEqual(findGaps(e.events).gaps, []);
});

test('World Peace timer is frozen by a pause in both modes', async () => {
  for (const mode of ['shift', 'skip']) {
    const { e } = await active();
    assert.ok((await e.declarePeace('u1')).ok);
    const end0 = e.peaceEndReal().toMillis();
    at('2026-12-09T10:00:00'); await e.pause(); at('2026-12-09T20:00:00'); await e.resume({ mode });
    assert.equal(e.peaceEndReal().toMillis(), end0 + 10 * 3600e3, mode);
  }
});

test('a window shifted past midnight is rejected on edit with a clear message instead of wrapping', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-09T03:30:00'); await e.resume(); // 9 h shift: window 3-5 AM
  assert.equal(e.windowText(), '3:00–5:00 AM');
  const r = await e.setSchedule({ windowStart: '23:00', windowEnd: '01:00' }); assert.equal(r.ok, false); assert.match(r.msg, /end after it starts/);
  assert.equal(e.shiftMs(), 9 * 3600e3, 'a rejected edit changes nothing');
});

test('a restart in the middle of a shifted game keeps the shift and does not repeat events', async () => {
  const { e } = await active();
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T21:00:00'); await e.resume();
  const saved = JSON.parse(JSON.stringify(e.state)), players = [...e.players.values()].map((p) => ({ ...p })), log = e.events;
  const e2 = new Engine({ ...store(), load: async () => ({ players, votes: {}, state: saved, infra: null }), loadEvents: async () => log }, { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 3 });
  await e2.init(); e2.hooks = {};
  assert.equal(e2.shiftMs(), 150 * 60000); assert.equal(e2.windowText(), '8:30–10:30 PM'); assert.equal(e2.inWindow(), true);
  const n = e2.events.length; at('2026-12-08T21:00:30'); await e2.tick();
  assert.equal(e2.events.filter((x) => x.type === 'ap.daily').length, 0, 'nothing is replayed');
  assert.equal(e2.events.length, n);
});

