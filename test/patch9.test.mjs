import './strict.mjs';
// Patch 9: exact window boundaries and event order (TS-01, TS-24, TM-10, EN-04).
// Window is [OP_STR, OP_END): a command at 18:00:00 is accepted, one at 20:00:00 is not. Every command ticks the scheduler first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
async function game(n = 3) {
  at('2026-12-07T21:00:00');
  const s = { load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
    saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} };
  const e = new Engine(s, { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); at('2026-12-08T18:00:05'); await e.tick();
  // park the tanks on known tiles, u1 and u2 adjacent (distance 1)
  [...e.players.values()].forEach((p, i) => { p.x = i === 1 ? 1 : i * 3; p.y = i === 1 ? 0 : 5; });
  return e;
}
const sched = (e, from = 0) => e.events.slice(from).filter((x) => x.type === 'sched.run' && x.ok).map((x) => x.name);

test('TS-01: a command one second before OP_STR is rejected, at OP_STR it is accepted and sees the daily AP', async () => {
  const e = await game(); at('2026-12-08T20:30:00'); await e.tick();   // close day 1
  const u1 = e.players.get('u1'), ap0 = u1.ap;
  at('2026-12-09T17:59:59'); const early = await e.pass('u1');
  assert.equal(early.ok, false); assert.match(early.msg, /Outside the operation window/); assert.equal(u1.ap, ap0, 'no AP yet');
  at('2026-12-09T18:00:00'); const r = await e.move('u1', 'down', 1);
  assert.equal(r.ok, true, r.msg); assert.equal(u1.ap, ap0 + 1 - 1, 'the +1 daily AP was granted before the move was paid');
});

test('TS-01: a command at 19:59:59 is accepted; at OP_END exactly it is rejected', async () => {
  const e = await game(); at('2026-12-09T18:00:00'); await e.tick();
  at('2026-12-09T19:59:59'); assert.equal((await e.pass('u1')).ok, true);
  at('2026-12-09T20:00:00'); const late = await e.pass('u2');
  assert.equal(late.ok, false); assert.match(late.msg, /Outside the operation window/);
});

test('TS-01: at OP_END the window closes first, then the penalty; a command at 20:00:00 cannot save a tank', async () => {
  const e = await game(); at('2026-12-09T18:00:00'); await e.tick();
  at('2026-12-09T19:59:59'); await e.pass('u1');        // u1 acted in time
  at('2026-12-09T20:00:00'); await e.pass('u2');        // u2 is one second late
  assert.equal(e.players.get('u1').hearts, 3, 'on time: no penalty');
  assert.equal(e.players.get('u2').hearts, 2, 'late: the penalty ran before the command was judged');
  assert.equal(e.players.get('u3').hearts, 2, 'idle: penalty');
});

test('TS-24: every action is refused one second before OP_STR and at OP_END, by command and button alike', async () => {
  const e = await game(4); at('2026-12-08T20:30:00'); await e.tick();
  e.players.get('u1').ap = 10;
  const tries = () => [e.move('u1', 'down', 1), e.attack('u1', 'u2'), e.upgrade('u1', 1), e.heal('u1'), e.transfer('u1', 'u2', 1), e.pass('u1'), e.declarePeace('u1')];
  for (const when of ['2026-12-09T17:59:59', '2026-12-09T20:00:00']) {
    at(when); await e.tick(); const ap = e.players.get('u1').ap;   // the 18:00 daily grant falls between the two times, so compare per time
    for (const [i, r] of (await Promise.all(tries())).entries()) { assert.equal(r.ok, false, `${when} action ${i}`); assert.match(r.msg, /Outside the operation window/, `${when} action ${i}`); }
    assert.equal(e.players.get('u1').ap, ap, 'nothing was charged');
  }
});

test('TM-10: a normal day runs its events in the documented order', async () => {
  const e = await game(); at('2026-12-08T20:30:00'); await e.tick(); const n0 = e.events.length;   // day 1 is closed first
  for (const t of ['17:35', '17:40', '17:50', '18:00', '19:50', '20:00']) { at(`2026-12-09T${t}:00`); await e.tick(); }
  assert.deepEqual(sched(e, n0), ['remind_jury', 'remind_open', 'tally', 'daily', 'remind_close', 'penalty']);
});

test('TM-10: one late tick spanning a whole day still runs the events in order, grant before open, tally before grant', async () => {
  const e = await game(); at('2026-12-08T20:30:00'); await e.tick(); const n0 = e.events.length;   // day 1 is closed first
  at('2026-12-09T20:30:00'); await e.tick();            // wakes up after OP_END of day 2 and the days in between
  const names = sched(e, n0), seqOf = (t) => e.events.slice(n0).find((x) => x.type === t)?.seq;
  assert.deepEqual(names, ['remind_jury', 'remind_open', 'tally', 'daily', 'remind_close', 'penalty']);
  assert.ok(seqOf('jury.tally') < seqOf('ap.daily'), 'the jury tally is recorded before the daily AP');
  assert.ok(seqOf('ap.daily') < seqOf('penalty'), 'AP grant before the penalty');
});

test('TM-10: scheduled effects are idempotent: ticking the same minute twice applies nothing twice', async () => {
  const e = await game(); at('2026-12-09T18:00:00'); await e.tick(); const ap = e.players.get('u1').ap, n = e.events.length;
  await e.tick(); await e.tick();
  assert.equal(e.players.get('u1').ap, ap); assert.equal(e.events.length, n);
  at('2026-12-09T20:00:00'); await e.tick(); const h = e.players.get('u1').hearts; await e.tick(); await e.tick();
  assert.equal(e.players.get('u1').hearts, h, 'the penalty ran once');
});
