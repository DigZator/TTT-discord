import './strict.mjs';
// Patch 7: invariants after every player command (EN-23), whole-number amounts (EN-14, EN-15), random-play fuzz (TS-10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function active(n = 4) {
  at('2026-12-07T21:00:00');
  const e = new Engine(store(), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); at('2026-12-08T18:00:10'); await e.tick(); assert.equal(e.state.status, 'active');
  return e;
}
// small seeded PRNG so a failing run can be replayed
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test('upgrade and transfer reject non-integer amounts without cost', async () => {
  const e = await active(), a = e.players.get('u1'), b = e.players.get('u2'); a.ap = 10; b.x = a.x + 1 < e.gridSize() ? a.x + 1 : a.x - 1; b.y = a.y;
  for (const bad of [1.5, NaN, Infinity, '2', null]) {
    assert.equal((await e.upgrade('u1', bad)).ok, false, `upgrade ${bad}`);
    assert.equal((await e.transfer('u1', 'u2', bad)).ok, false, `transfer ${bad}`);
  }
  assert.equal(a.ap, 10); assert.equal(a.invested, 0); assert.deepEqual(e.invariantErrors(), []);
});

test('a broken invariant after a command is reported (strict mode throws)', async () => {
  const e = await active(); e.players.get('u2').ap = -5;
  await assert.rejects(() => e.pass('u1'), /invariant broken after pass/);
});

test('fuzz: 40 random games of random commands never break an invariant', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed), n = 2 + Math.floor(r() * 7), e = await active(n), ids = [...e.players.keys()];
    const pick = (a) => a[Math.floor(r() * a.length)];
    for (let i = 0; i < 150 && e.state.status === 'active'; i++) {
      const uid = pick(ids), tid = pick(ids), k = Math.floor(r() * 8);
      for (const p of e.players.values()) if (p.alive && r() < 0.1) p.ap += 1; // keep AP flowing so every action type is reached
      try {
        if (k === 0) await e.move(uid, pick(['up', 'down', 'left', 'right']), 1 + Math.floor(r() * 4));
        else if (k === 1 || k === 2) await e.attack(uid, tid);
        else if (k === 3) await e.upgrade(uid, Math.floor(r() * 12) - 2);
        else if (k === 4) await e.heal(uid);
        else if (k === 5) await e.transfer(uid, tid, Math.floor(r() * 6) - 1);
        else if (k === 6) await e.pass(uid);
        else await e.upgrade(uid, 0.5 + Math.floor(r() * 3));
      } catch (err) { assert.fail(`seed ${seed}, step ${i}: ${err.message}`); }
      assert.deepEqual(e.invariantErrors(), [], `seed ${seed}, step ${i}`);
    }
  }
});

// TS-10 (full game): drive whole games through the schedule (daily AP, window open/close, jury tally, penalties, peace, end)
// with random players, checking the invariants after every step and that a finished game scores once.
test('full-game fuzz: 25 random games run through the schedule keep every invariant and end cleanly', async () => {
  let ended = 0;
  for (let seed = 101; seed <= 125; seed++) {
    const r = rng(seed), n = 3 + Math.floor(r() * 6), e = await active(n), pick = (a) => a[Math.floor(r() * a.length)];
    const ids = [...e.players.keys()];
    let day = DateTime.fromISO('2026-12-08T18:00:10', { zone: TZ });
    for (let d = 0; d < 40 && e.state.status === 'active'; d++) {
      const burst = 6 + Math.floor(r() * 25);
      for (let i = 0; i < burst && e.state.status === 'active'; i++) {
        at(day.plus({ minutes: 1 + i * 3 }).toISO().slice(0, 19)); // inside the 18:00-20:00 window
        const uid = pick(ids), tid = pick(ids), k = Math.floor(r() * 9);
        if (k === 0 || k === 1) await e.move(uid, pick(['up', 'down', 'left', 'right']), 1 + Math.floor(r() * 3));
        else if (k === 2 || k === 3) await e.attack(uid, tid);
        else if (k === 4) await e.upgrade(uid, 1 + Math.floor(r() * 3));
        else if (k === 5) await e.heal(uid);
        else if (k === 6) await e.transfer(uid, tid, 1 + Math.floor(r() * 3));
        else if (k === 7) await e.vote(uid, tid);
        else if (r() < 0.3) await e.declarePeace(uid); else await e.pass(uid);
        assert.deepEqual(e.invariantErrors(), [], `seed ${seed}, day ${d}`);
      }
      day = day.plus({ days: 1 }); // the next OP_STR; ticks also run the previous OP_END, penalty and jury tally
      at(day.toISO().slice(0, 19)); await e.tick();
      assert.deepEqual(e.invariantErrors(), [], `seed ${seed}, rollover to day ${d + 1}`);
    }
    if (e.state.status === 'ended') {
      ended++;
      const seqs = e.events.map((x) => x.seq); assert.deepEqual(seqs, seqs.map((_, i) => i + 1), `seed ${seed}: gapless event log`);
      assert.equal(e.events.filter((x) => x.type === 'game.end').length, 1, `seed ${seed}: game ends once`);
    }
  }
  assert.ok(ended >= 10, `at least 10 of 25 games should finish (got ${ended})`);
});
