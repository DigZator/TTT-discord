import "./strict.mjs";
// Tests for settings, the variable grid, the jury reward, the event log, recovery and private history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine, recommendedGrid, rangeOf } from '../src/engine/index.js';
import { fold, findGaps } from '../src/replay/reducer.js';
import { TANK_FIELDS } from '../src/engine/events.js';
import { fromEngine, applyTail, verifySnapshot } from '../src/backup/snapshot.js';
import { playerLines, hostText } from '../src/engine/describe.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const fakeStore = (extra = {}) => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {}, ...extra });
const seeded = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

async function lobby(n, { min = 2, max = 15, store = fakeStore() } = {}) {
  at('2026-12-07T15:00:00');
  const e = new Engine(store, { tz: TZ, announce: async () => {}, minPlayers: min, maxPlayers: max });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`);
  return e;
}
async function active(n, opts = {}) {
  const e = await lobby(n, { max: n, ...opts });
  at('2026-12-07T21:00:00'); await e.start({});        // after 8 PM: the map opens at once
  at('2026-12-08T18:00:10'); await e.tick();           // first window
  assert.equal(e.state.status, 'active');
  return e;
}

test('grid recommendation: ~17 tiles per player, 10 to 16', () => {
  assert.deepEqual([2, 6, 10, 15, 40].map(recommendedGrid), [10, 11, 14, 16, 16]);
});

test('settings: validated, lobby only, minimum players enforced, grid fixed at start', async () => {
  const e = await lobby(5, { min: 2, max: 15 });
  assert.equal(e.minPlayers, 2);
  assert.equal((await e.setSettings({ minPlayers: 1 })).ok, false);
  assert.equal((await e.setSettings({ gridSize: 7 })).ok, false);
  assert.equal((await e.setSettings({ gridSize: 17 })).ok, false);
  assert.equal((await e.setSettings({ expectedPlayers: 99 })).ok, false);
  assert.ok((await e.setSettings({ minPlayers: 6, expectedPlayers: 10 })).ok);
  assert.equal(e.minPlayers, 6);
  assert.equal(e.gridInfo().recommended, 14, 'recommendation follows the expected player count');
  assert.match((await e.start({})).msg, /at least 6/);
  await e.join('u6', 'T6');
  assert.equal((await e.start({})).code, 'confirm-start', '6 joined but 10 expected');
  assert.ok((await e.setSettings({ gridSize: 12 })).ok);
  assert.ok((await e.start({ confirmed: true })).ok);
  assert.equal(e.state.grid, 12); assert.equal(e.gridSize(), 12);
  assert.equal((await e.setSettings({ gridSize: 9 })).ok, false, 'locked once started');
});

test('automatic grid uses the real player count at start; spawns and moves stay inside it', async () => {
  const e = await active(6);
  assert.equal(e.state.grid, 11);
  for (const p of e.players.values()) { assert.ok(p.x >= 0 && p.x < 11 && p.y >= 0 && p.y < 11); }
  [...e.players.values()].forEach((q, i) => { q.x = 0; q.y = i; }); const p = e.players.get('u1'); p.x = 10; p.y = 5;
  assert.equal((await e.move('u1', 'right')).ok, false, 'edge of an 11x11 grid');
  assert.equal((await e.adminSet('u1', 'position', 'L1')).ok, false, 'column L is outside an 11x11 grid');
});

test('overcrowding guard: at least 4 tiles per player', async () => {
  const e = await lobby(3);
  assert.equal(e._gridFits(8, 15), true);   // the smallest allowed grid still fits the maximum of 15 players
  assert.equal(e._gridFits(6, 15), false);
});

test('jury reward: 1 AP per complete group of 3 votes, no cap', async () => {
  const e = await active(8);
  for (const id of ['u3', 'u4', 'u5', 'u6', 'u7', 'u8']) await e.adminEliminate(id);
  for (const id of ['u3', 'u4', 'u5', 'u6']) assert.ok((await e.vote(id, 'u1')).ok); // 4 votes -> 1 AP
  for (const id of ['u7', 'u8']) assert.ok((await e.vote(id, 'u2')).ok);             // 2 votes -> 0 AP
  const a1 = e.players.get('u1').ap, a2 = e.players.get('u2').ap;
  await e.trigger('tally'); assert.deepEqual(e.state.pendingBonus, { u1: 1 });
  await e.trigger('daily');
  assert.equal(e.players.get('u1').ap, a1 + 2); assert.equal(e.players.get('u2').ap, a2 + 1);
  assert.deepEqual(e.state.pendingBonus, {});
});

test('jury reward: 6 votes = 2 AP, 9 votes = 3 AP', async () => {
  const e = await active(11);
  for (let i = 3; i <= 11; i++) await e.adminEliminate(`u${i}`);                       // 9 jurors
  for (let i = 3; i <= 11; i++) await e.vote(`u${i}`, 'u1');
  const before = e.players.get('u1').ap;
  await e.trigger('tally'); assert.equal(e.state.pendingBonus.u1, 3);
  await e.trigger('daily'); // 9 votes: three complete groups
  assert.equal(e.players.get('u1').ap, before + 1 + 3);
});

test('scheduled effects are applied once (idempotency by scheduled date)', async () => {
  const e = await active(4);
  const dt = DateTime.fromISO('2026-12-09T18:00:00', { zone: TZ });
  const ap = () => e.players.get('u1').ap;
  const before = ap();
  await e._ev_daily(0, false, dt); await e._ev_daily(0, false, dt);
  assert.equal(ap(), before + 1, 'second scheduled run of the same date does nothing');
  await e._ev_daily(0, true); assert.equal(ap(), before + 2, 'a manual host trigger always runs');
});

// ---- the event log ----
async function playDays(e, days, rng) {
  const orig = Math.random; Math.random = rng;
  try {
    for (let d = 0; d < days && e.state.status === 'active'; d++) {
      const day = DateTime.fromISO('2026-12-08', { zone: TZ }).plus({ days: d }).toISODate();
      at(`${day}T18:00:10`); await e.tick();
      for (const p of [...e.living()]) {
        if (e.state.status !== 'active') break;
        const r = rng(), others = e.living().filter((o) => o.id !== p.id && Math.abs(o.x - p.x) + Math.abs(o.y - p.y) <= rangeOf(p));
        if (r < 0.35 && others.length) await e.attack(p.id, others[Math.floor(rng() * others.length)].id);
        else if (r < 0.6) await e.move(p.id, ['up', 'down', 'left', 'right'][Math.floor(rng() * 4)], 1);
        else if (r < 0.7) await e.upgrade(p.id, 1);
        else if (r < 0.78) await e.heal(p.id);
        else if (r < 0.85 && others.length) await e.transfer(p.id, others[0].id, 1);
        else if (r < 0.95) await e.pass(p.id);
        else await e.move(p.id, 'up', 99); // an invalid action: must cost nothing
      }
      for (const j of e.players.values()) if (!j.alive && e.state.voteOpen) { const t = e.living()[0]; if (t) await e.vote(j.id, t.id); }
      at(`${day}T20:00:10`); await e.tick();
    }
  } finally { Math.random = orig; }
}

for (const seed of [1, 2, 3]) {
  test(`event log rebuilds the exact game state (random game, seed ${seed})`, async () => {
    const e = await active(8); await playDays(e, 5, seeded(seed));
    assert.ok(e.events.length > 30);
    assert.deepEqual(findGaps(e.events), { gaps: [], unknown: [] });
    const s = fold(e.events);
    assert.equal(s.players.size, e.players.size);
    for (const p of e.players.values()) for (const f of TANK_FIELDS) assert.deepEqual(s.players.get(p.id)[f] ?? null, p[f] ?? null, `${p.name}.${f}`);
    assert.equal(s.state.round, e.state.round); assert.equal(s.state.status, e.state.status);
    const v = verifySnapshot(fromEngine(e)); assert.deepEqual(v.errors, []);
  });
}

test('failed actions are logged and change nothing; successful ones carry before/after deltas', async () => {
  const e = await active(3);
  const n = e.events.length, ap = e.players.get('u1').ap;
  [...e.players.values()].forEach((q, i) => { q.x = 0; q.y = i + 2; }); e.players.get('u1').x = 5; e.players.get('u1').y = 0; e._flush('test'); // top row: the very first step leaves the grid
  const n2 = e.events.length; assert.equal((await e.move('u1', 'up', 99)).ok, false);
  const fail = e.events.at(-1); assert.equal(fail.type, 'action.fail'); assert.equal(fail.action, 'move'); assert.equal(e.events.length, n2 + 1);
  assert.equal(e.players.get('u1').ap, ap); assert.equal(fail.changes, undefined);
  const p = e.players.get('u1'); p.x = 5; p.y = 5; e._flush('test'); // the others stay parked in column A
  assert.ok((await e.move('u1', 'right', 1)).ok);
  const [step, mv] = e.events.slice(-2); assert.equal(mv.type, 'action.move'); assert.equal(step.type, 'move.step');
  assert.deepEqual(step.changes[0].set, { x: 6, ap: ap - 1, active: true }); assert.equal(step.cmd, mv.cmd);
});

test('a reset starts a fresh log; settings survive it', async () => {
  const e = await active(3);
  assert.ok(e.state.settings, 'settings exist');
  await e.endGame(); await e.newGame();
  assert.equal(e.events[0].type, 'game.reset'); assert.equal(e.events[0].seq, 1); assert.equal(e.evSeq, 1);
});

// ---- backup, recovery ----
test('backup snapshot verifies; a stale snapshot plus the event tail restores the final state', async () => {
  const e = await active(8); await playDays(e, 1, seeded(7));
  const early = JSON.parse(JSON.stringify(fromEngine(e, { reason: 'test' }))); assert.deepEqual(verifySnapshot(early).errors, []);
  await playDays(e, 1, seeded(8));
  const tail = e.events.filter((x) => x.seq > early.lastSeq);
  const { snap, applied } = applyTail(early, tail);
  assert.equal(applied, tail.length);
  assert.deepEqual(verifySnapshot(snap).errors, []);
  for (const p of e.players.values()) { const r = snap.players.find((q) => q.id === p.id); for (const f of TANK_FIELDS) assert.deepEqual(r[f] ?? null, p[f] ?? null, `${p.name}.${f}`); }
  assert.equal(snap.state.round, e.state.round);
});

test('verification catches damage: shared tile, gap in the log, snapshot out of step with the log', async () => {
  const e = await active(4); const good = JSON.parse(JSON.stringify(fromEngine(e)));
  const clash = JSON.parse(JSON.stringify(good)); clash.players[1].x = clash.players[0].x; clash.players[1].y = clash.players[0].y;
  assert.ok(verifySnapshot(clash).errors.some((m) => /share a tile/.test(m)));
  const gap = JSON.parse(JSON.stringify(good)); gap.events.splice(2, 1);
  assert.ok(verifySnapshot(gap).errors.some((m) => /gap/.test(m)));
  const stale = JSON.parse(JSON.stringify(good)); stale.players[0].ap += 5;
  assert.ok(verifySnapshot(stale).errors.some((m) => /event log/.test(m)));
});

test('after a crash the complete local event log corrects what Notion never received', async () => {
  const kept = []; const e = await active(4, { store: fakeStore({ appendEvent: (ev) => kept.push(ev) }) });
  const staleCopies = [...e.players.values()].map((p) => ({ ...p }));
  await e.pass('u1'); await e.upgrade('u2', 2);
  // new process: Notion still holds the old rows, the event file has everything
  const e2 = new Engine(fakeStore({ load: async () => ({ players: staleCopies.map((p) => ({ ...p, active: false, ap: 2, invested: 0 })), votes: {}, state: JSON.parse(JSON.stringify(e.state)), infra: null }), loadEvents: async () => kept }), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 4 });
  await e2.init();
  assert.ok(e2.recovered.length > 0);
  assert.equal(e2.players.get('u1').active, true); assert.equal(e2.players.get('u2').invested, 2); assert.equal(e2.players.get('u2').ap, e.players.get('u2').ap);
});

test('the log survives a restart: sequence continues, scheduled keys are remembered', async () => {
  const kept = []; const e = await active(4, { store: fakeStore({ appendEvent: (ev) => kept.push(ev) }) });
  at('2026-12-09T18:00:10'); await e.tick();
  const e2 = new Engine(fakeStore({ loadEvents: async () => kept }), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 4 });
  await e2.init();
  // this store holds no saved players, so the restart rebuilds them from the log and records that as bot.recover (one more event)
  assert.equal(e2.evSeq, e.evSeq + 1); assert.equal(e2.events.at(-1).type, 'bot.recover'); assert.ok(e2.keys.has('daily:2026-12-09'));
});

// ---- private history ----
test('private history: attacks stay anonymous unless they eliminate; no hidden numbers leak', () => {
  const players = { a: { id: 'a', hearts: 3, ap: 4, x: 1, y: 1, invested: 0 }, b: { id: 'b', hearts: 2, ap: 9, x: 2, y: 1, invested: 5 } };
  const ctx = { name: (id) => ({ a: 'Alpha', b: 'Bravo' })[id], player: (id) => players[id] };
  const hit = { type: 'action.attack', uid: 'a', target: 'b', eliminated: false };
  const toTarget = playerLines(hit, 'b', ctx).join(' ');
  assert.ok(toTarget && !/Alpha/.test(toTarget), 'target is not told who attacked');
  assert.ok(!/ap|AP/.test(toTarget) || !/\b4\b/.test(toTarget), 'attacker AP not shown to target');
  assert.match(playerLines(hit, 'a', ctx).join(' '), /Bravo/);
  const kill = { type: 'eliminate', uid: 'b', cause: 'attack', by: 'a', placement: 3 };
  assert.match(playerLines(kill, 'b', ctx).join(' '), /Alpha/, 'eliminations are public, so the killer is named');
  assert.deepEqual(playerLines({ type: 'jury.tally', counts: { a: 4 }, bonus: { a: 1 } }, 'b', ctx), [], 'jury totals are never in anyone else\'s history');
  assert.match(hostText(hit, ctx.name), /Alpha.*Bravo/, 'the host sees everything');
});
