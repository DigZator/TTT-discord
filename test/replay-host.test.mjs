// Phase 2, delivery layer: the Discord side with stub channels. The file's content is tested in replay.test.mjs.
import './strict.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { mixin } from '../src/engine/util.js';
import { ReplayExportMethods } from '../src/host/replayExport.js';
import { HistoryMethods } from '../src/discord/rooms/history.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {}, saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function active(n = 3) {
  at('2026-12-07T15:00:00');
  const e = new Engine(store(), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n }); await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  at('2026-12-07T21:00:00'); await e.start({}); at('2026-12-08T18:00:10'); await e.tick(); return e;
}
class Host {} ; mixin(Host, ReplayExportMethods);
function rig(e, { logger = true } = {}) {
  const sent = [], posts = [], errors = [], tags = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttt-'));
  const thread = { archived: false, send: async (m) => { sent.push(m); } };
  const s = { infra: {}, saveInfra() {}, hostRoleId: 'ROLE1', store: { eventDir: dir }, guild: { channels: { fetch: async () => null } },
    chan: async () => (logger ? { threads: { create: async (o) => { thread.opts = o; return thread; } } } : null),
    post: async (k, text, extra) => { posts.push({ k, text, extra }); }, logTag: (t, x) => tags.push([t, x]), error: (err, ctx) => errors.push([ctx, String(err.message)]) };
  const h = new Host(); h.s = s; h.e = e;
  return { h, sent, posts, errors, tags, dir, thread, s };
}

test('a finished game: verified, saved on disk, posted to a thread in #masterlogger with the file attached', async () => {
  const e = await active(); await e.endGame(); const { h, sent, dir, thread, tags, s } = rig(e);
  const r = await h.exportReplayFile('game end');
  assert.equal(r.ok, true); assert.equal(r.complete, true); assert.match(r.name, /^replay-ttt-\d{8}T\d{6}Z\.json$/);
  assert.equal(thread.opts.name, '🎞️ replays'); assert.ok(s.infra.replayThread === undefined || typeof s.infra.replayThread === 'string');
  assert.equal(sent.length, 1); assert.match(sent[0].content, /finished \(host\)/); assert.match(sent[0].content, /verified/);
  assert.equal(sent[0].files[0].name, r.name);
  const disk = path.join(dir, 'replays', r.name); assert.ok(fs.existsSync(disk));
  const file = JSON.parse(fs.readFileSync(disk, 'utf8')); assert.equal(file.header.format, 'ttt-replay'); assert.equal(file.final.verification.ok, true);
  assert.ok(tags.some(([t]) => t === 'REPLAY'));
});

test('a game still running is exported on demand, marked in progress, and not saved as the final file', async () => {
  const e = await active(); const { h, sent, dir } = rig(e);
  const r = await h.exportReplayFile('host request');
  assert.equal(r.ok, true); assert.equal(r.complete, false); assert.match(r.name, /-in-progress\.json$/); assert.match(sent[0].content, /game in progress/);
  assert.equal(fs.existsSync(path.join(dir, 'replays')), false, 'no local copy until the game is over');
});

test('verification failure: nothing is published, nothing is saved, the Host role is pinged, an error is recorded', async () => {
  const e = await active(); await e.endGame(); e.players.get('u2').hearts = 1; // drift no event describes
  const { h, sent, posts, errors, dir } = rig(e);
  const r = await h.exportReplayFile('game end');
  assert.equal(r.ok, false); assert.match(r.error, /Verification failed/); assert.ok(r.mismatches.some((m) => /T2\.hearts/.test(m)));
  assert.equal(sent.length, 0); assert.equal(fs.existsSync(path.join(dir, 'replays')), false);
  assert.equal(posts.length, 1); assert.equal(posts[0].k, 'logger'); assert.match(posts[0].text, /<@&ROLE1>.*FAILED verification/s); assert.match(posts[0].text, /T2\.hearts/);
  assert.deepEqual(posts[0].extra.allowedMentions, { roles: ['ROLE1'] });
  assert.equal(errors.length, 1); assert.equal(errors[0][0], 'replay export');
});

test('no #masterlogger: a clear message, no throw; a second export while one runs is refused', async () => {
  const e = await active(); const { h } = rig(e, { logger: false });
  const r = await h.exportReplayFile('x'); assert.equal(r.ok, false); assert.match(r.error, /masterlogger/);
  const { h: h2 } = rig(e); h2._replayBusy = true; assert.match((await h2.exportReplayFile('x')).error, /already running/);
});

test('game end triggers the export by itself, after the engine lock is released', async () => {
  const e = await active(); await e.endGame();
  const end = e.events.find((x) => x.type === 'game.end'), calls = [];
  const self = { engine: e, histQ: new Map(), backupSoon() {}, host: { exportReplayFile: async (why) => { calls.push(why); } }, error() {} };
  HistoryMethods.prototype.onEvent.call(self, end);
  assert.deepEqual(calls, [], 'not synchronous: the engine still holds its lock when the hook runs');
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['game end']);
  HistoryMethods.prototype.onEvent.call(self, e.events.find((x) => x.type === 'game.map')); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['game end'], 'other events do not trigger it');
});
