import './strict.mjs';
// Patch 4: tank-name sanitising (ID-08, OD-15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine/index.js';
import { skeleton, mixedScript, isReserved } from '../src/engine/players/names.js';

const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function make() {
  const e = new Engine(store(), { tz: 'America/New_York', announce: async () => {}, minPlayers: 2, maxPlayers: 4 });
  await e.init(); e.hooks = {};
  await e.join('u1', 'rahul_92', 1); await e.join('u2', 'Priya', 2); await e.join('u3', 'Sam', 3);
  return e;
}

test('skeleton ignores case, spacing, punctuation and look-alike letters', () => {
  assert.equal(skeleton('Iron Bear'), skeleton('iron_bear'));
  assert.equal(skeleton('Pr1ya'), skeleton('Priya'));
  assert.equal(skeleton('Prіya'), skeleton('Priya'), 'Cyrillic і');
  assert.equal(skeleton('Sаm'), skeleton('Sam'), 'Cyrillic а');
  assert.notEqual(skeleton('Sam'), skeleton('Sim2'));
});

test('mixed-script and reserved detection', () => {
  assert.equal(mixedScript('Sаm'), true); assert.equal(mixedScript('Привет'), false); assert.equal(mixedScript('Sam'), false);
  for (const n of ['Host', 'h0st', 'The Host', 'Admin', 'Admin 2', 'TTT Bot', 'Mod', 'Hоst']) assert.equal(isReserved(n), true, n);
  for (const n of ['Hostile', 'Ghost', 'Iron Bear', 'Modest', 'Hermit']) assert.equal(isReserved(n), false, n);
});

test('players cannot take look-alikes of other tanks, other accounts, or the Host', async () => {
  const e = await make();
  assert.equal((await e.setTankName('u1', 'Pr1ya')).ok, false, 'look-alike of another tank');
  assert.equal((await e.setTankName('u1', 'priya')).ok, false, 'case only');
  assert.equal((await e.setTankName('u1', 'Sаm')).ok, false, 'mixed script');
  assert.equal((await e.setTankName('u2', 'Host')).ok, false, 'reserved');
  assert.equal((await e.setTankName('u2', 'H0st 2')).ok, false, 'reserved look-alike');
  assert.equal((await e.setTankName('u1', 'r4hul')).ok, true, 'unrelated name is fine');
});

test('a tank name copying another player’s account name is refused, even when that tank has renamed', async () => {
  const e = await make();
  assert.ok((await e.setTankName('u2', 'Pink Fox')).ok);
  assert.equal((await e.setTankName('u3', 'Priya')).ok, false, 'Priya is still her public account name');
  assert.equal((await e.setTankName('u3', 'Pr1ya')).ok, false);
  assert.ok((await e.setTankName('u2', 'Priya')).ok, 'players may use their own account name');
});

test('the Host override skips the reserved and impersonation checks but not uniqueness', async () => {
  const e = await make();
  assert.ok((await e.setTankName('u3', 'Host Sam', { host: true })).ok);
  assert.ok((await e.setTankName('u2', 'Pink Fox')).ok);
  assert.equal((await e.setTankName('u3', 'Priya', { host: true })).ok, true, 'host may assign an account-name copy');
  assert.equal((await e.setTankName('u1', 'priya', { host: true })).ok, false, 'still unique (u3 now holds the name)');
});

test('empty or mention-like names are still rejected', async () => {
  const e = await make();
  for (const n of ['@everyone', '<@123>', '#general', 'ab']) assert.equal((await e.setTankName('u1', n)).ok, false, n);
});
