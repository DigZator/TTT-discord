import './strict.mjs';
// Patch 3: per-game archive channel and persistent game counter (CF-13, AR-16), public #game-results.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { ensureArchiveChannel, gameNo, gameTag } from '../src/discord/archiveIo.js';
import { ArchiveMethods } from '../src/host/archive.js';

test('game numbering: first game is 001', () => {
  assert.equal(gameNo({}), 1); assert.equal(gameNo(null), 1); assert.equal(gameNo({ gameNo: 12 }), 12);
  assert.equal(gameTag(1), 'game-001'); assert.equal(gameTag(42), 'game-042'); assert.equal(gameTag(1000), 'game-1000');
});

function fakeServer() {
  const made = [], chans = new Map([['r', { id: 'r', name: 'game-results', parentId: 'cat' }]]);
  const s = { infra: { channels: { results: 'r' } }, buildOW: () => ({ hidden: ['HIDDEN'] }),
    chan: async (k) => chans.get(s.infra.channels[k]),
    guild: { channels: { fetch: async () => chans, create: async (o) => { const c = { id: `c${made.length}`, ...o, parentId: o.parent }; made.push(o); chans.set(c.id, c); return c; } } } };
  return { s, made };
}

test('the archive channel is host-only, named game-NNN-archive, in the ARCHIVE category, and reused when it exists', async () => {
  const { s, made } = fakeServer();
  const a = await ensureArchiveChannel(s, 'game-001');
  assert.equal(made.length, 1); assert.equal(a.name, 'game-001-archive'); assert.equal(made[0].parent, 'cat');
  assert.equal(made[0].type, ChannelType.GuildText); assert.deepEqual(made[0].permissionOverwrites, ['HIDDEN']);
  const b = await ensureArchiveChannel(s, 'game-001'); assert.equal(b.id, a.id, 'a resumed job finds the same channel'); assert.equal(made.length, 1);
  const c = await ensureArchiveChannel(s, 'game-002'); assert.notEqual(c.id, a.id); assert.equal(c.name, 'game-002-archive');
});

test('the counter moves on once per played game, and not on a repeated reset or a reset from the lobby', async () => {
  let saved = 0;
  const e = { state: { status: 'ended' }, players: new Map(), newGame: async function () { this.state.status = 'lobby'; }, };
  const s = { infra: {}, saveInfra() { saved++; }, art: { clear: async () => {} }, setAllianceOpen: async () => {}, unassignRoom: async () => {}, syncJury: async () => {}, ui: new Map() };
  s.infra.rooms = [];
  const h = Object.create(ArchiveMethods.prototype); h.s = s; h.e = e;
  await h.resetGame(); assert.equal(s.infra.gameNo, 2);
  await h.resetGame(); assert.equal(s.infra.gameNo, 2, 'already in the lobby: no second bump');
  e.state.status = 'active'; await h.resetGame(); assert.equal(s.infra.gameNo, 3);
});
