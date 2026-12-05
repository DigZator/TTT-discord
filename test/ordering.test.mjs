// Phase 1: event ordering and schema. seq is gapless, ts strictly increasing, a move is one event per tile under one command.
import './strict.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { findGaps } from '../src/replay/reducer.js';
import { validateEvent, readEvents, EVENT_TYPES, SCHEMA } from '../src/engine/schema.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const fakeStore = (extra = {}) => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {}, ...extra });
async function active(n) {
  at('2026-12-07T15:00:00');
  const e = new Engine(fakeStore(), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`);
  at('2026-12-07T21:00:00'); await e.start({});
  at('2026-12-08T18:00:10'); await e.tick();
  return e;
}
// Hand-placing a tank: any other living tank already on that tile is first moved to a free one, so random spawns cannot collide (EN-23).
const place = (e, uid, x, y) => {
  const p = e.players.get(uid), size = e.gridSize();
  for (const o of e.players.values()) {
    if (o === p || !o.alive || o.x !== x || o.y !== y) continue;
    const taken = new Set([...e.players.values()].filter((q) => q.alive && q.x != null).map((q) => `${q.x},${q.y}`)); taken.add(`${x},${y}`);
    outer: for (let yy = size - 1; yy >= 0; yy--) for (let xx = size - 1; xx >= 0; xx--) if (!taken.has(`${xx},${yy}`)) { o.x = xx; o.y = yy; break outer; }
  }
  p.x = x; p.y = y; e._flush('test');
};

test('a 3-tile move is three ordered step events under one command, then a summary', async () => {
  const e = await active(3); place(e, 'u1', 2, 2); place(e, 'u2', 9, 9); place(e, 'u3', 9, 8);
  e.players.get('u1').ap = 5; e._flush('test');
  const n = e.events.length;
  assert.ok((await e.move('u1', 'right', 3)).ok);
  const evs = e.events.slice(n);
  assert.deepEqual(evs.map((x) => x.type), ['move.step', 'move.step', 'move.step', 'action.move']);
  assert.deepEqual(evs.slice(0, 3).map((x) => x.step), [1, 2, 3]);
  assert.equal(new Set(evs.map((x) => x.cmd)).size, 1, 'one command id');
  assert.deepEqual(evs.slice(0, 3).map((x) => x.changes[0].set.x), [3, 4, 5], 'each step moves one tile');
  assert.deepEqual(evs.slice(0, 3).map((x) => x.changes[0].set.ap), [4, 3, 2], 'each step costs 1 AP');
  assert.equal(evs[3].input.amount, 3); assert.equal(evs[3].outcome, 'ok');
  assert.ok(evs.every((x) => x.actor === 'u1' && x.recv_ts));
  assert.equal(e.players.get('u1').x, 5); assert.equal(e.players.get('u1').ap, 2);
});

test('a move blocked at its first step records one failure and no step events', async () => {
  const e = await active(3); place(e, 'u1', 2, 2); place(e, 'u2', 3, 2); place(e, 'u3', 9, 9);
  e.players.get('u1').ap = 5; e._flush('test');
  const n = e.events.length;
  assert.equal((await e.move('u1', 'right', 3)).ok, false);
  const evs = e.events.slice(n); assert.deepEqual(evs.map((x) => x.type), ['action.fail']); assert.equal(evs[0].outcome, 'fail');
  assert.equal(e.players.get('u1').x, 2);
});

test('seq is gapless and ts strictly increasing even when the clock does not move', async () => {
  const e = await active(4);
  for (let i = 0; i < 10; i++) await e.pass('u1'); // the clock is frozen by the test, so every event has the same "now"
  await Promise.all([e.pass('u2'), e.pass('u3'), e.pass('u4'), e.heal('u1')]); // simultaneous commands
  assert.deepEqual(findGaps(e.events), { gaps: [], unknown: [] });
  e.events.forEach((ev, i) => { assert.equal(ev.seq, i + 1); if (i) assert.ok(DateTime.fromISO(ev.ts) > DateTime.fromISO(e.events[i - 1].ts), `ts of ${ev.seq} must exceed ts of ${ev.seq - 1}`); });
});

test('simultaneous commands: processed one at a time in lock order, each with its own command id', async () => {
  const e = await active(4); const n = e.events.length;
  await Promise.all([e.pass('u1'), e.pass('u2'), e.pass('u3')]);
  const evs = e.events.slice(n).filter((x) => x.type === 'action.pass');
  assert.deepEqual(evs.map((x) => x.actor), ['u1', 'u2', 'u3']);
  assert.equal(new Set(evs.map((x) => x.cmd)).size, 3);
  assert.ok(evs.every((x) => x.recv_ts));
});

test('the sequence continues strictly after a restart', async () => {
  const kept = []; at('2026-12-07T15:00:00');
  const e = new Engine(fakeStore({ appendEvent: (ev) => kept.push(ev) }), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 3 });
  await e.init(); e.hooks = {}; await e.join('u1', 'A'); await e.join('u2', 'B');
  const e2 = new Engine(fakeStore({ loadEvents: async () => kept }), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 3 });
  await e2.init(); const last = e2.events.at(-1);
  e2.record('bot.error', { where: 'test', message: 'x' });
  const next = e2.events.at(-1); assert.equal(next.seq, last.seq + 1); assert.ok(DateTime.fromISO(next.ts) > DateTime.fromISO(last.ts));
});

test('a scripted game produces only schema-valid events (the strict engine throws otherwise)', async () => {
  const e = await active(4); place(e, 'u1', 3, 3); place(e, 'u2', 4, 3); place(e, 'u3', 9, 9); place(e, 'u4', 9, 8);
  e.players.get('u1').ap = 9; e._flush('test');
  await e.move('u1', 'up', 2); await e.attack('u1', 'u2'); await e.heal('u1'); await e.upgrade('u1', 2); await e.transfer('u1', 'u2', 1); await e.pass('u3'); await e.move('u1', 'up', 99);
  e.record('role.change', { uid: 'u1', from: ['spectator'], to: 'tank' }); e.record('art.upload', { uid: 'u1', msgId: '1' }); e.record('art.remove', { uid: 'u1' });
  e.record('archive.step', { step: 'copy', source: 'killfeed', ok: true });
  at('2026-12-08T19:55:00'); await e.tick(); at('2026-12-09T18:00:10'); await e.tick();
  for (const ev of e.events) assert.deepEqual(validateEvent(ev), [], `event ${ev.seq} ${ev.type}`);
  assert.ok(e.events.some((x) => x.type === 'sched.run' && x.ok), 'scheduled operations are recorded');
  assert.ok(e.events.some((x) => x.type === 'jury.round'), 'the jury round is recorded');
});

test('jury.round lists every juror, how each voted, and votes that did not count', async () => {
  const e = await active(5); const [a, b, c, d, f] = ['u1', 'u2', 'u3', 'u4', 'u5'];
  // eliminate u1 and u2 by hand, then let u1 vote for a tank that is later eliminated; u2 does not vote
  for (const id of [a, b]) { const p = e.players.get(id); p.alive = false; p.hearts = 0; }
  e._flush('test'); e.state.voteOpen = true;
  assert.ok((await e.vote(a, c)).ok);
  e.players.get(c).alive = false; e.players.get(c).hearts = 0; e._flush('test'); // the tank u1 voted for dies before the tally
  await e._ev_tally(0, true);
  const r = e.events.findLast((x) => x.type === 'jury.round');
  assert.deepEqual(r.jurors.sort(), [a, b, c].sort());
  assert.equal(r.votes[a], c); assert.equal(r.votes[b], null);
  assert.deepEqual(r.void, { [a]: c }); assert.deepEqual(r.counts, {}); assert.deepEqual(r.bonus, {});
});

test('a failing scheduled operation is recorded (sched.run + bot.error) and does not stop the tick', async () => {
  const e = await active(3); const boom = e._ev_daily; e._ev_daily = async () => { throw new Error('boom'); };
  const n = e.events.length; at('2026-12-09T18:00:10'); await e.tick();
  const evs = e.events.slice(n);
  assert.ok(evs.some((x) => x.type === 'sched.run' && x.name === 'daily' && x.ok === false && x.error === 'boom'));
  assert.ok(evs.some((x) => x.type === 'bot.error')); e._ev_daily = boom;
});

test('v1 logs are still readable; unknown versions are refused; invalid events are caught', () => {
  assert.equal(readEvents([{ v: 1, seq: 1, type: 'game.reset' }, { v: 2, seq: 2, type: 'game.reset' }]).length, 2);
  assert.throws(() => readEvents([{ v: 9, seq: 1 }]));
  assert.ok(validateEvent({ v: 2, seq: 1, ts: 'x', type: 'nope', day: 0, round: 0 }).length);
  assert.ok(validateEvent({ v: 2, seq: 1, ts: 'x', type: 'action.heal', day: 0, round: 0 }).length, 'missing uid');
  assert.ok(validateEvent({ v: 2, seq: 1, ts: 'x', type: 'action.heal', day: 0, round: 0, uid: 'a', typo: 1 }).length, 'unexpected field');
});

test('every event type the code emits is in the schema, and every schema type has a description', () => {
  const src = []; const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = `${d}/${f.name}`; if (f.isDirectory()) walk(p); else if (p.endsWith('.js')) src.push(fs.readFileSync(p, 'utf8')); } }; walk('src');
  const used = new Set(); for (const code of src) for (const m of code.matchAll(/(?:_event|record)\(\s*'([a-z]+\.[a-z]+)'/g)) used.add(m[1]);
  for (const t of used) assert.ok(EVENT_TYPES.includes(t), `${t} is emitted but not in schema/event.v2.json`);
  for (const t of EVENT_TYPES) assert.ok(SCHEMA.types[t].doc, `${t} has no description`);
});
