import './strict.mjs';
// Patch 6: Host edit path obeys the engine invariants (HP-08, EN-24, EN-23).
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
  const posts = [], e = new Engine(store(), { tz: TZ, announce: async (t) => { posts.push(t); }, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); at('2026-12-08T18:00:10'); await e.tick(); assert.equal(e.state.status, 'active');
  return { e, posts };
}

test('a fresh game satisfies every invariant', async () => { const { e } = await active(); assert.deepEqual(e.invariantErrors(), []); });

test('blank, signed, decimal, hex and exponent values are rejected; nothing changes', async () => {
  const { e } = await active(), p = e.players.get('u1'), ap = p.ap;
  for (const bad of ['', '  ', '-1', '1.5', '0x3', '1e1', 'abc', '12345']) { const r = await e.adminSet('u1', 'ap', bad); assert.equal(r.ok, false, JSON.stringify(bad)); }
  assert.equal(p.ap, ap);
  assert.equal((await e.adminSet('u1', 'ap', '1000')).ok, false, 'AP typo guard');
  assert.equal((await e.adminSet('u1', 'ap', '999')).ok, true);
});

test('valid edits work, are logged with before/after, and keep the invariants', async () => {
  const { e } = await active(), p = e.players.get('u1'), n0 = e.events.length;
  assert.equal((await e.adminSet('u1', 'hearts', '4')).ok, true); assert.equal(p.hearts, 4);
  assert.equal((await e.adminSet('u1', 'invested', '9')).ok, true); assert.equal(p.invested, 9);
  assert.equal((await e.adminSet('u1', 'hearts', '5')).ok, false); assert.equal(p.hearts, 4);
  assert.equal((await e.adminSet('u1', 'invested', '21')).ok, false);
  const ev = e.events.slice(n0).filter((x) => x.type === 'admin.set'); assert.equal(ev.length, 2);
  assert.deepEqual([ev[0].before, ev[0].after], [3, 4]); assert.deepEqual(e.invariantErrors(), []);
});

test('position: off-grid, occupied and malformed tiles are refused; a free tile works', async () => {
  const { e } = await active(), a = e.players.get('u1'), b = e.players.get('u2'), size = e.gridSize();
  const tileOf = (p) => `${'ABCDEFGHIJKLMNOP'[p.x]}${p.y + 1}`;
  assert.equal((await e.adminSet('u1', 'position', tileOf(b))).ok, false, 'occupied');
  for (const bad of ['A0', `A${size + 1}`, 'Z3', '7C', '']) assert.equal((await e.adminSet('u1', 'position', bad)).ok, false, bad);
  const free = []; for (let x = 0; x < size; x++) for (let y = 0; y < size; y++) if (![...e.players.values()].some((p) => p.x === x && p.y === y)) free.push(`${'ABCDEFGHIJKLMNOP'[x]}${y + 1}`);
  assert.equal((await e.adminSet('u1', 'position', free[0])).ok, true); assert.equal(tileOf(a), free[0]); assert.deepEqual(e.invariantErrors(), []);
});

test('hearts 0 goes through the real elimination path', async () => {
  const { e, posts } = await active(4), p = e.players.get('u2'); p.ap = 5; p.invested = 5;
  const r = await e.adminSet('u2', 'hearts', '0');
  assert.equal(r.ok, true); assert.equal(p.alive, false); assert.equal(p.ap, 0); assert.equal(p.invested, 0); assert.equal(p.x, null); assert.equal(p.placement, 4);
  assert.ok(e.events.some((x) => x.type === 'eliminate' && x.uid === 'u2' && x.cause === 'host'));
  assert.ok(posts.some((t) => /eliminated by the host/.test(t))); assert.deepEqual(e.invariantErrors(), []);
});

test('eliminating by hearts 0 can end the game (win check runs)', async () => {
  const { e } = await active(2);
  await e.adminSet('u2', 'hearts', '0'); assert.equal(e.state.status, 'ended');
});

test('an edit that would break an invariant is rolled back', async () => {
  const { e } = await active(), p = e.players.get('u1'), before = { hearts: p.hearts, ap: p.ap };
  const orig = e.invariantErrors.bind(e); let first = true; e.invariantErrors = () => { if (first) { first = false; return ['forced']; } return orig(); };
  const r = await e.adminSet('u1', 'ap', '7'); assert.equal(r.ok, false); assert.match(r.msg, /forced/);
  assert.deepEqual({ hearts: p.hearts, ap: p.ap }, before);
});

test('the invariant check catches corrupted state', async () => {
  const { e } = await active(), a = e.players.get('u1'), b = e.players.get('u2');
  b.x = a.x; b.y = a.y; assert.match(e.invariantErrors().join(), /share/);
  b.x = 99; assert.match(e.invariantErrors().join(), /off the/);
  b.x = a.x + 0; a.ap = -1; assert.match(e.invariantErrors().join(), /AP is -1/);
});
