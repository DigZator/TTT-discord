import './strict.mjs';
// Patch 8: World Peace and scoring worked examples (TS-07, TS-08, SC-06, SC-07, LC-10, WP-05, WP-06, WP-08, WP-09, WP-10, WP-12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
async function game(n) {
  at('2026-12-07T21:00:00');
  const scores = [], posts = [], s = { load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
    saveState() {}, log() {}, addScores(rows) { scores.push(rows); }, addVote() {}, archivePlayer() {}, archiveGame: async () => {} };
  const e = new Engine(s, { tz: TZ, announce: async (t) => { posts.push(t); }, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  await e.start({}); at('2026-12-08T18:00:05'); await e.tick();
  assert.equal(e.state.status, 'active');
  return { e, scores, posts };
}
const pts = (scores) => Object.fromEntries(scores.flat().map(([id, , v, p]) => [id, v + p]));
const kinds = (e) => e.events.map((x) => x.type);
// Plays one day: window opens at 18:00, the given tanks pass at 19:00, the window closes at 20:00 (penalty runs).
async function day(e, date, keepAlive = []) {
  at(`${date}T18:00:05`); await e.tick();
  at(`${date}T19:00:00`); for (const u of keepAlive) await e.pass(u);
  at(`${date}T20:00:05`); await e.tick();
}

test('peace completes at its exact timestamp, not a second earlier', async () => {
  const { e, scores } = await game(3);
  at('2026-12-08T18:30:00'); await e.adminEliminate('u3'); assert.ok((await e.declarePeace('u1')).ok);
  await day(e, '2026-12-08', ['u1', 'u2']); await day(e, '2026-12-09', ['u1', 'u2']); await day(e, '2026-12-10', ['u1', 'u2']);
  at('2026-12-11T18:00:05'); await e.tick();
  at('2026-12-11T18:29:59'); await e.tick(); assert.equal(e.state.status, 'active', 'one second early');
  at('2026-12-11T18:30:00'); await e.tick(); assert.equal(e.state.status, 'ended');
  assert.deepEqual(pts(scores), { u1: 30, u2: 30, u3: 0 });
});

test('OD-10: peace ends before a later same-day event, so the penalty never runs', async () => {
  const { e, scores } = await game(3);
  at('2026-12-08T19:30:00'); await e.adminEliminate('u3'); await e.declarePeace('u1');   // ends 2026-12-11 19:30
  await day(e, '2026-12-08', ['u1', 'u2']); await day(e, '2026-12-09', ['u1', 'u2']); await day(e, '2026-12-10', ['u1', 'u2']);
  at('2026-12-11T18:00:05'); await e.tick();
  at('2026-12-11T20:05:00'); await e.tick();            // one tick spans peace end (19:30) and OP_END (20:00)
  assert.equal(e.state.status, 'ended');
  const end = kinds(e).lastIndexOf('game.end');
  assert.ok(!kinds(e).slice(end + 1).includes('penalty'), 'no penalty after the game ended');
  assert.equal(e.players.get('u1').hearts, 3); assert.equal(e.players.get('u2').hearts, 3);
  assert.deepEqual(pts(scores), { u1: 30, u2: 30, u3: 0 });
});

test('WP-06: a penalty elimination during peace neither cancels nor resets it; the eliminated tank scores 0', async () => {
  const { e, scores } = await game(3);
  at('2026-12-08T18:30:00'); await e.declarePeace('u1'); const declaredAt = e.state.peaceAt;
  e.players.get('u3').hearts = 1;
  await day(e, '2026-12-08', ['u1', 'u2']);               // u3 is inactive: eliminated at 20:00
  assert.equal(e.players.get('u3').alive, false); assert.equal(e.state.peaceActive, true); assert.equal(e.state.peaceAt, declaredAt);
  await day(e, '2026-12-09', ['u1', 'u2']); await day(e, '2026-12-10', ['u1', 'u2']);
  at('2026-12-11T18:00:05'); await e.tick(); at('2026-12-11T18:30:00'); await e.tick();
  assert.equal(e.state.status, 'ended');
  assert.deepEqual(pts(scores), { u1: 30, u2: 30, u3: 0 });
});

test('WP-09: a penalty that removes every remaining tank during peace is a collective loss', async () => {
  const { e, scores } = await game(2);
  at('2026-12-08T18:30:00'); assert.ok((await e.declarePeace('u1')).ok);
  for (const p of e.players.values()) p.hearts = 1;
  at('2026-12-08T20:00:05'); await e.tick();
  assert.equal(e.state.status, 'ended');
  assert.equal(e.events.find((x) => x.type === 'game.end').kind, 'collective');
  assert.deepEqual(pts(scores), { u1: 0, u2: 0 });
});

test('WP-08: a penalty that leaves one tank during peace is a solo win, not a peace split', async () => {
  const { e, scores } = await game(3);
  at('2026-12-08T18:30:00'); await e.declarePeace('u1');
  for (const id of ['u2', 'u3']) e.players.get(id).hearts = 1;
  await day(e, '2026-12-08', ['u1']);
  assert.equal(e.state.status, 'ended'); assert.equal(e.events.find((x) => x.type === 'game.end').kind, 'solo');
  assert.deepEqual(pts(scores), { u1: 100, u2: 50, u3: 50 }, 'u2 and u3 fell together and share rank 2');
});

test('WP-01/02: refused above 3 tanks and outside the window; only one declaration per game, even after a rejection', async () => {
  const { e } = await game(4);
  assert.equal((await e.declarePeace('u1')).ok, false, '4 tanks');
  at('2026-12-08T18:30:00'); await e.adminEliminate('u4');
  at('2026-12-08T20:30:00'); assert.equal((await e.declarePeace('u1')).ok, false, 'window closed');
  at('2026-12-09T18:30:00'); await e.tick(); assert.ok((await e.declarePeace('u1')).ok);
  const a = e.players.get('u1'), b = e.players.get('u2'); b.x = a.x; b.y = a.y === 0 ? 1 : a.y - 1; a.ap = 2;
  assert.ok((await e.attack('u1', 'u2')).ok); assert.equal(e.state.peaceActive, false);
  const again = await e.declarePeace('u3'); assert.equal(again.ok, false); assert.match(again.msg, /already declared/);
});

test('WP-12 / OD-06: a Host elimination during pending peace counts; peace splits among those left', async () => {
  const { e, scores } = await game(3);
  at('2026-12-08T18:30:00'); await e.declarePeace('u1');
  await e.adminEliminate('u3');                           // 2 tanks left, peace still pending
  assert.equal(e.state.peaceActive, true);
  await day(e, '2026-12-08', ['u1', 'u2']); await day(e, '2026-12-09', ['u1', 'u2']); await day(e, '2026-12-10', ['u1', 'u2']);
  at('2026-12-11T18:00:05'); await e.tick(); at('2026-12-11T18:30:00'); await e.tick();
  assert.deepEqual(pts(scores), { u1: 30, u2: 30, u3: 0 });
});

test('WP-10: daily AP, the jury and the penalty keep running during peace', async () => {
  const { e } = await game(3);
  at('2026-12-08T18:30:00'); await e.adminEliminate('u3'); await e.declarePeace('u1');
  const ap0 = e.players.get('u1').ap;
  await day(e, '2026-12-08', ['u1', 'u2']); at('2026-12-09T18:00:05'); await e.tick();
  assert.equal(e.players.get('u1').ap, ap0 + 1, 'the 18:00 AP grant still happens');
  assert.ok(kinds(e).includes('jury.round'));
  await e.pass('u1'); at('2026-12-09T20:00:05'); await e.tick();
  assert.equal(e.players.get('u2').hearts, 2, 'the inactive tank lost a heart');
  assert.equal(e.state.peaceActive, true);
});

test('LC-10 / SC-06: a game is scored once; later ticks and host actions cannot score or end it again', async () => {
  const { e, scores } = await game(3);
  await e.adminEliminate('u3'); await e.adminEliminate('u2');
  assert.equal(e.state.status, 'ended'); assert.equal(scores.length, 1, 'one score write');
  const endEv = e.events.filter((x) => x.type === 'game.end'); assert.equal(endEv.length, 1);
  const logged = Object.fromEntries(endEv[0].scores.map((s) => [s.uid, s.victory + s.placement]));
  assert.deepEqual(logged, pts(scores), 'the score write matches the event log');
  at('2026-12-12T18:00:05'); await e.tick(); at('2026-12-12T20:00:05'); await e.tick();
  await e.adminEliminate('u1');
  assert.equal(scores.length, 1); assert.equal(e.events.filter((x) => x.type === 'game.end').length, 1);
  assert.deepEqual(e.invariantErrors(), []);
});
