import './strict.mjs';
// Patch 1: Show Killer (CF-10), Tank-role reminders (CF-16), multi-tile moves (OD-01), map release (CF-07), double-click guard (UI-06), Flag removal (OD-14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { buildRecap } from '../src/engine/recap.js';
import { inflight } from '../src/discord/util.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function make(n = 3) {
  const posts = [];
  const e = new Engine(store(), { tz: TZ, announce: async (t, o = {}) => { posts.push({ t, ...o }); }, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  return { e, posts };
}
async function active(n = 3) {
  at('2026-12-07T21:00:00'); const r = await make(n); await r.e.start({});
  at('2026-12-08T18:00:10'); await r.e.tick();
  assert.equal(r.e.state.status, 'active');
  r.posts.length = 0; return r;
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

test('Show Killer defaults to false and survives a reset', async () => {
  const { e } = await make();
  assert.equal(e.showKiller, false);
  await e.setShowKiller(true); assert.equal(e.showKiller, true);
  assert.equal(e.events.at(-1).type, 'settings.change');
  await e.newGame(); assert.equal(e.showKiller, true, 'host settings survive resets');
});

test('Show Killer off: an attack elimination names only the victim', async () => {
  const { e, posts } = await active();
  place(e, 'u1', 2, 2); place(e, 'u2', 3, 2); place(e, 'u3', 9, 9); e.players.get('u2').hearts = 1;
  await e.attack('u1', 'u2');
  const line = posts.find((p) => p.t.includes('💀')).t;
  assert.match(line, /T2 was eliminated/); assert.doesNotMatch(line, /T1/);
  assert.equal(buildRecap(e).kills[0].how, 'eliminated', 'the recap follows the same switch');
});

test('Show Killer on: the killing blow names the killer; a penalty reads "eliminated by inactivity"', async () => {
  const { e, posts } = await active(4);
  await e.setShowKiller(true);
  place(e, 'u1', 2, 2); place(e, 'u2', 3, 2); place(e, 'u3', 9, 9); place(e, 'u4', 9, 0); e.players.get('u2').hearts = 1;
  await e.attack('u1', 'u2');
  assert.match(posts.find((p) => p.t.includes('💀')).t, /T1 eliminated T2/);
  assert.match(buildRecap(e).kills[0].how, /eliminated by T1/);
  posts.length = 0;
  e.players.get('u3').hearts = 1; await e.pass('u1'); await e.pass('u4');
  at('2026-12-08T20:00:10'); await e.tick();
  assert.match(posts.find((p) => p.t.includes('💀')).t, /T3 was eliminated by inactivity/);
});

test('Show Killer off: a penalty elimination names only the victim', async () => {
  const { e, posts } = await active(4);
  e.players.get('u3').hearts = 1; await e.pass('u1'); await e.pass('u2'); await e.pass('u4');
  at('2026-12-08T20:00:10'); await e.tick();
  const line = posts.find((p) => p.t.includes('💀')).t;
  assert.match(line, /T3 was eliminated\./); assert.doesNotMatch(line, /inactivity/);
});

test('both window reminders ask for the Tank-role ping; no other killfeed post does', async () => {
  at('2026-12-07T21:00:00'); const { e, posts } = await make(); await e.start({});
  at('2026-12-08T17:40:05'); await e.tick();
  at('2026-12-08T18:00:05'); await e.tick();
  at('2026-12-08T19:50:05'); await e.tick();
  const open = posts.find((p) => /opens in/.test(p.t)), close = posts.find((p) => /closes in/.test(p.t));
  assert.ok(open?.pingTank && close?.pingTank, 'reminders carry pingTank');
  assert.ok(posts.filter((p) => !/opens in|closes in/.test(p.t)).every((p) => !p.pingTank));
});

test('multi-tile move: earlier steps stand, the first invalid step and all later ones fail', async () => {
  const { e } = await active();
  place(e, 'u1', 2, 2); place(e, 'u2', 5, 2); place(e, 'u3', 9, 9); e.players.get('u1').ap = 5; e._flush('test');
  const n = e.events.length, r = await e.move('u1', 'right', 4);
  assert.ok(r.ok); assert.match(r.msg, /Moved 2 tiles/); assert.match(r.msg, /Only 2 of 4 steps/); assert.match(r.msg, /blocked by a tank at F3/);
  const p = e.players.get('u1'); assert.equal(p.x, 4); assert.equal(p.ap, 3); assert.equal(p.active, true);
  const evs = e.events.slice(n); assert.deepEqual(evs.map((x) => x.type), ['move.step', 'move.step', 'action.move']);
  assert.equal(evs[2].amount, 2); assert.equal(evs[2].requested, 4); assert.equal(evs[2].input.amount, 4);
});

test('multi-tile move: AP running out stops the move; zero valid steps is a failure that costs nothing', async () => {
  const { e } = await active();
  place(e, 'u1', 2, 2); place(e, 'u2', 0, 9); place(e, 'u3', 9, 9);
  const p = e.players.get('u1'); p.ap = 2; e._flush('test');
  const r = await e.move('u1', 'down', 5); assert.match(r.msg, /Moved 2 tiles/); assert.match(r.msg, /Not enough AP for step 3/); assert.equal(p.ap, 0);
  p.active = false; e._flush('test');
  const bad = await e.move('u1', 'down', 1); assert.equal(bad.ok, false); assert.equal(p.ap, 0); assert.equal(p.active, false);
});

test('map release (CF-07): before the cut-off at once; cut-off to MAP_REL scheduled; from MAP_REL at once', async () => {
  const cases = [['2026-12-08T05:59:00', 'briefing'], ['2026-12-08T06:00:00', 'scheduled'], ['2026-12-08T19:59:00', 'scheduled'], ['2026-12-08T20:00:00', 'briefing'], ['2026-12-08T23:30:00', 'briefing'], ['2026-12-08T03:00:00', 'briefing']];
  for (const [t, want] of cases) { at(t); const { e } = await make(); await e.start({}); assert.equal(e.state.status, want, t); }
  at('2026-12-08T10:00:00'); const { e } = await make(); await e.start({});
  assert.equal(DateTime.fromISO(e.state.mapAt).setZone(TZ).toFormat('HH:mm'), '20:00');
});

test('schedule edit: a map release less than 12 h before the first window is refused', async () => {
  const { e } = await make();
  const bad = await e.setSchedule({ mapRelease: '10:00' }); assert.equal(bad.ok, false); assert.match(bad.msg, /at least 12 h/);
  assert.ok((await e.setSchedule({ mapRelease: '05:00' })).ok, '13 h before the window is fine');
  assert.ok((await e.setSchedule({ mapRelease: '18:00' })).ok, 'exactly at the window start is a 24 h lead');
  assert.equal((await e.setSchedule({ windowStart: '08:00', windowEnd: '10:00', mapRelease: '21:00' })).ok, false, '11 h before an 08:00 window');
  assert.ok((await e.setSchedule({ windowStart: '08:00', windowEnd: '10:00', mapRelease: '20:00' })).ok, 'exactly 12 h is allowed');
});

test('double-click guard: a second press is refused until the first has finished', () => {
  const g = inflight();
  assert.equal(g.begin('u1'), true); assert.equal(g.begin('u1'), false); assert.equal(g.begin('u2'), true);
  g.end('u1'); assert.equal(g.begin('u1'), true);
});

test('the Host Flag tool is gone (a tank flag is tank art, nothing else)', async () => {
  const { e } = await make(); assert.equal(e.flagPlayer, undefined);
});
