import './strict.mjs';
// Patch 10: range-limited targeting (EN-17), mid-game schedule edits (TM-17, OD-13) and local-time stamps (TM-18).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { dist, rangeOf, tile } from '../src/engine/constants.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const unix = (iso) => Math.floor(DateTime.fromISO(iso, { zone: TZ }).toSeconds());
const stamp = (iso) => `<t:${unix(iso)}:t>`;
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
function engine(n) {
  const posts = [], s = { load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
    saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} };
  const e = new Engine(s, { tz: TZ, announce: async (t, o) => { posts.push({ t, ...o }); }, minPlayers: 2, maxPlayers: n });
  return { e, posts };
}
async function active(n = 4) {
  at('2026-12-07T21:00:00'); const { e, posts } = engine(n); await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); at('2026-12-08T18:00:05'); await e.tick();
  assert.equal(e.state.status, 'active');
  [...e.players.values()].forEach((p, i) => { p.x = i; p.y = 9; }); // a neat row along the bottom, one tile apart
  return { e, posts };
}
const put = (e, uid, x, y) => { const p = e.players.get(uid); p.x = x; p.y = y; };

// ---------- EN-17: targeting ----------
test('EN-17: autocomplete lists exactly the living tanks inside the caller\'s own range, nearest first', async () => {
  const { e } = await active(5); const me = e.players.get('u1'); put(e, 'u1', 4, 4);
  put(e, 'u2', 4, 5); put(e, 'u3', 6, 4); put(e, 'u4', 9, 9); put(e, 'u5', 5, 5);
  e.players.get('u5').alive = false; // out of the game: never offered
  const r = rangeOf(me), list = e.targetsInRange('u1');
  assert.deepEqual(list.map((t) => t.id), ['u2', 'u3'].filter((id) => dist(me, e.players.get(id)) <= r));
  assert.ok(list.every((t, i) => i === 0 || dist(me, e.players.get(list[i - 1].id)) <= dist(me, e.players.get(t.id))), 'nearest first');
  assert.ok(!list.some((t) => t.id === 'u1'), 'never yourself');
  assert.match(list[0].label, /T2 — E6 \(distance 1\)/);
});

test('EN-17: it is the same set the rules allow, and range is the caller\'s own (property over random layouts)', async () => {
  const { e } = await active(6), r = rng(7), ids = [...e.players.keys()];
  for (let n = 0; n < 60; n++) {
    const used = new Set();
    for (const id of ids) { let x, y; do { x = Math.floor(r() * 10); y = Math.floor(r() * 10); } while (used.has(`${x},${y}`)); used.add(`${x},${y}`); put(e, id, x, y); e.players.get(id).invested = Math.floor(r() * 6) * 1; }
    for (const id of ids) {
      const me = e.players.get(id), want = ids.filter((o) => o !== id && dist(me, e.players.get(o)) <= rangeOf(me)).sort();
      assert.deepEqual(e.targetsInRange(id).map((t) => t.id).sort(), want, `layout ${n}, ${id}`);
    }
  }
});

test('EN-17: a listed tank can be attacked and an unlisted one cannot; filtering by what is typed; nothing offered when not playing', async () => {
  const { e } = await active(4); put(e, 'u1', 0, 0); put(e, 'u2', 1, 0); put(e, 'u3', 9, 9); put(e, 'u4', 0, 1); e.players.get('u1').ap = 5;
  assert.deepEqual(e.targetsInRange('u1').map((t) => t.id).sort(), ['u2', 'u4']);
  assert.deepEqual(e.targetsInRange('u1', 't4').map((t) => t.id), ['u4'], 'filter by name');
  assert.deepEqual(e.targetsInRange('u1', 'b1').map((t) => t.id), ['u2'], 'filter by tile');
  assert.ok((await e.attack('u1', 'u2')).ok);
  const far = await e.attack('u1', 'u3'); assert.equal(far.ok, false); assert.match(far.msg, /range/i);
  e.players.get('u2').alive = false; assert.deepEqual(e.targetsInRange('u2'), [], 'an eliminated tank gets nothing');
});

test('EN-17: the "no tanks in range" placeholder and an ambiguous name/tile give clear messages and cost nothing', async () => {
  const { e } = await active(4); const a = e.players.get('u1'); a.ap = 5; put(e, 'u1', 0, 0); put(e, 'u2', 1, 0);
  for (const act of [() => e.attack('u1', '__none__'), () => e.transfer('u1', '__none__', 1)]) {
    const r = await act(); assert.equal(r.ok, false); assert.match(r.msg, /no tank in your range/i);
  }
  e.players.get('u3').name = 'A10'; put(e, 'u3', 5, 5); put(e, 'u4', 0, 9);   // a tank called A10, and another standing on tile A10
  const amb = await e.attack('u1', 'a10'); assert.equal(amb.ok, false); assert.match(amb.msg, /more than one tank/);
  assert.equal((await e.attack('u1', 'b1')).ok, true, 'a plain tile still resolves (case-insensitive)');
  assert.equal(a.ap, 4, 'only the successful attack was paid');
});

test('EN-17: a player cannot register a name that looks like a map tile; the Host still can', async () => {
  at('2026-12-07T10:00:00'); const { e } = engine(4); await e.init(); e.hooks = {};
  await e.join('u1', 'Player1', 1);
  for (const bad of ['A10', 'p16', 'b12']) { const r = await e.setTankName('u1', bad); assert.equal(r.ok, false, bad); assert.match(r.msg, /map tile/); }
  assert.match((await e.setTankName('u1', 'C7')).msg, /3–16 characters/, 'shorter tile names already fail the length rule');
  assert.equal((await e.setTankName('u1', 'Q17')).ok, true, 'Q17 is not on a 16x16 board');
  assert.equal((await e.setTankName('u1', 'A10', { host: true })).ok, true, 'the Host may still choose it');
});

// ---------- TM-18: Discord timestamps ----------
test('TM-18: window times are Discord timestamps of the real instants; the plain texts stay in the game zone', async () => {
  const { e } = await active(3);   // 2026-12-08, window 18:00-20:00
  assert.equal(e.startStamp(), stamp('2026-12-08T18:00:00')); assert.equal(e.endStamp(), stamp('2026-12-08T20:00:00'));
  assert.equal(e.windowStamp(), `${stamp('2026-12-08T18:00:00')}–${stamp('2026-12-08T20:00:00')}`);
  assert.equal(e.tallyStamp(), stamp('2026-12-08T17:50:00')); assert.equal(e.mapStamp(), stamp('2026-12-08T20:00:00'));
  assert.equal(e.windowText(), '6:00–8:00 PM'); assert.equal(e.endText(), '8:00 PM');
});

test('TM-18: reminders, the open/close announcements, status and rejections carry stamps, not bare clock text', async () => {
  const { e, posts } = await active(3);
  at('2026-12-08T19:50:05'); await e.tick();
  const closing = posts.find((p) => /closes in 10 minutes/.test(p.t)); assert.ok(closing); assert.ok(closing.t.includes(stamp('2026-12-08T20:00:00')), closing.t);
  at('2026-12-08T20:00:05'); await e.tick();
  assert.ok(posts.some((p) => /window is closed/.test(p.t) && p.t.includes(stamp('2026-12-08T20:00:00'))), 'close announcement');
  at('2026-12-08T21:00:00'); const out = await e.pass('u1');
  assert.match(out.msg, /Outside the operation window/); assert.ok(out.msg.includes(stamp('2026-12-08T18:00:00')) && out.msg.includes(stamp('2026-12-08T20:00:00')));
  at('2026-12-09T18:30:00'); await e.tick();
  const st = (await e.status('u1')).msg; assert.ok(st.includes(stamp('2026-12-09T20:00:00')), st);
  assert.ok(![...posts.map((p) => p.t), out.msg, st].some((t) => /\b\d{1,2}:\d{2} (AM|PM)\b/.test(t)), 'no bare 12-hour clock text left in player messages');
});

test('TM-18: stamps follow a pause shift, like the texts', async () => {
  const { e } = await active(3);
  at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T21:00:00'); assert.ok((await e.resume()).ok);   // window now 20:30-22:30
  assert.equal(e.startStamp(), stamp('2026-12-08T20:30:00')); assert.equal(e.endStamp(), stamp('2026-12-08T22:30:00'));
});

// ---------- TM-17: schedule edits in a running game ----------
test('TM-17: a running game needs confirmation; nothing changes or is announced until it is given', async () => {
  const { e, posts } = await active(3); at('2026-12-08T18:30:00'); const before = JSON.stringify(e.sch), n = posts.length, ev = e.events.length;
  const ask = await e.setSchedule({ windowEnd: '21:00' });
  assert.equal(ask.ok, false); assert.equal(ask.code, 'confirm-schedule'); assert.match(ask.msg, /window closes: 20:00 → 21:00/);
  assert.equal(JSON.stringify(e.sch), before, 'unchanged'); assert.equal(posts.length, n, 'nothing announced'); assert.equal(e.events.length, ev, 'nothing logged');
  const done = await e.setSchedule({ windowEnd: '21:00' }, { confirmed: true });
  assert.equal(done.ok, true, done.msg); assert.equal(e.sch.windowEnd, '21:00');
  assert.ok(posts.some((p) => /schedule changed/.test(p.t) && p.channel === 'announcements'), 'public announcement');
  assert.ok(e.events.some((x) => x.type === 'schedule.change'));
});

test('TM-17: confirming a change that changes nothing saves and announces nothing', async () => {
  const { e, posts } = await active(3); at('2026-12-08T18:30:00'); const n = posts.length, ev = e.events.length;
  const r = await e.setSchedule({ windowEnd: '20:00', remindClose: e.sch.remindClose }, { confirmed: true });
  assert.equal(r.ok, true); assert.match(r.msg, /unchanged/); assert.equal(posts.length, n); assert.equal(e.events.length, ev);
});

test('TM-17: an open window can be extended, and then really closes at the new time', async () => {
  const { e } = await active(3); at('2026-12-08T19:00:00');
  assert.ok((await e.setSchedule({ windowEnd: '21:00' }, { confirmed: true })).ok);
  at('2026-12-08T20:05:00'); await e.tick();
  assert.equal(e.inWindow(), true); assert.ok((await e.pass('u1')).ok, 'still open at 20:05');
  assert.deepEqual([...e.players.values()].map((p) => p.hearts), [3, 3, 3], 'no penalty at the old time');
  at('2026-12-08T21:00:05'); await e.tick(); assert.equal(e.inWindow(), false);
  assert.equal(e.players.get('u2').hearts, 2, 'the penalty ran at the new closing time'); assert.equal(e.players.get('u1').hearts, 3);
});

test('TM-17: an open window is never shortened, even to a time still ahead', async () => {
  const { e } = await active(3); at('2026-12-08T19:00:00'); const before = JSON.stringify(e.sch);
  for (const end of ['19:30', '18:30']) {
    const r = await e.setSchedule({ windowEnd: end }, { confirmed: true });
    assert.equal(r.ok, false, end); assert.equal(r.code, 'schedule-unfair'); assert.match(r.msg, /never shortened/);
  }
  assert.equal(JSON.stringify(e.sch), before); assert.equal(e.inWindow(), true);
});

test('TM-17: a closed window cannot be reopened and the second opening of the day cannot be scheduled', async () => {
  const { e } = await active(3); at('2026-12-08T20:30:00'); await e.tick(); const before = JSON.stringify(e.sch);
  const reopen = await e.setSchedule({ windowEnd: '21:30' }, { confirmed: true });
  assert.equal(reopen.code, 'schedule-unfair'); assert.match(reopen.msg, /cannot be reopened/);
  const later = await e.setSchedule({ windowStart: '22:00', windowEnd: '23:00', mapRelease: '09:00' }, { confirmed: true });
  assert.equal(later.code, 'schedule-unfair'); assert.match(later.msg, /cannot open again/);
  assert.equal(JSON.stringify(e.sch), before);
  // changes that only touch earlier times of day (tomorrow's cycle) are fine
  assert.ok((await e.setSchedule({ windowStart: '17:00', windowEnd: '19:00', tally: 25 }, { confirmed: true })).ok);
});

test('TM-17: before today\'s window, a start time that has already passed is refused; a later one moves the AP grant', async () => {
  const { e } = await active(3); at('2026-12-08T20:30:00'); await e.tick();
  at('2026-12-09T15:00:00'); await e.tick(); const ap0 = e.players.get('u1').ap;
  const past = await e.setSchedule({ windowStart: '14:00', windowEnd: '16:00', mapRelease: '02:00' }, { confirmed: true });
  assert.equal(past.code, 'schedule-unfair'); assert.match(past.msg, /past/);
  assert.ok((await e.setSchedule({ windowStart: '19:00', windowEnd: '21:00', mapRelease: '07:00' }, { confirmed: true })).ok);
  at('2026-12-09T18:05:00'); await e.tick(); assert.equal(e.inWindow(), false); assert.equal(e.players.get('u1').ap, ap0, 'no grant at the old time');
  at('2026-12-09T19:00:05'); await e.tick(); assert.equal(e.inWindow(), true); assert.equal(e.players.get('u1').ap, ap0 + 1, 'the grant at the new time');
});

test('TM-17: reminder-only edits are allowed while the window is open (they only need confirmation)', async () => {
  const { e } = await active(3); at('2026-12-08T19:00:00');
  const r = await e.setSchedule({ remindClose: 20 }, { confirmed: true }); assert.equal(r.ok, true, r.msg); assert.equal(e.sch.remindClose, 20);
});

test('TM-17: during the briefing the first window may move later but not into the past', async () => {
  at('2026-12-07T21:00:00'); const { e, posts } = engine(3); await e.init(); e.hooks = {};
  for (let i = 1; i <= 3; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); assert.equal(e.state.status, 'briefing');
  assert.equal((await e.setSchedule({ windowStart: '19:00', windowEnd: '21:00' })).code, 'confirm-schedule');
  assert.ok((await e.setSchedule({ windowStart: '19:00', windowEnd: '21:00' }, { confirmed: true })).ok);
  assert.equal(DateTime.fromISO(e.state.activateAt).setZone(TZ).toFormat('ccc HH:mm'), 'Tue 19:00');
  assert.ok(posts.some((p) => /schedule changed/.test(p.t)));
  at('2026-12-08T17:00:00');                        // nothing has ticked: Tuesday 19:00 is still ahead, 16:00 is not
  const r = await e.setSchedule({ windowStart: '16:00', windowEnd: '18:00' }, { confirmed: true });
  assert.equal(r.code, 'schedule-unfair'); assert.match(r.msg, /past/); assert.equal(e.sch.windowStart, '19:00');
});

test('TM-17: lobby and scheduled games keep the old behaviour: no confirmation, no fairness rule', async () => {
  at('2026-12-07T10:00:00'); const { e } = engine(3); await e.init(); e.hooks = {};
  const r = await e.setSchedule({ windowStart: '14:00', windowEnd: '16:00', mapRelease: '02:00' }); assert.equal(r.ok, true, r.msg);
});
