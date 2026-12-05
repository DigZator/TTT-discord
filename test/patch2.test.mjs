import './strict.mjs';
// Patch 2: dashboards at /join and button availability (CF-11, ID-01, UI-08, UI-13).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { DashboardMethods } from '../src/discord/rooms/dashboard.js';
import { RoomMethods } from '../src/discord/rooms/rooms.js';
import { ReleaseMethods } from '../src/discord/structure/release.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {},
  saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function make(n = 3) {
  const e = new Engine(store(), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  return e;
}
// A stand-in for the Server: just what dashPayload reads.
const fake = (e) => ({ engine: e, ui: new Map(), art: { url: () => null }, colorOf: () => null,
  room: (n) => ({ n, uid: `u${n}` }), payload(n) { return DashboardMethods.prototype.dashPayload.call(this, n); } });
const ids = (pl) => pl.components.flatMap((r) => r.components.map((c) => c.data.custom_id));
const dis = (pl, id) => pl.components.flatMap((r) => r.components).find((c) => c.data.custom_id === id)?.data.disabled;
const ACTIONS = ['d:move:left', 'd:move:up', 'd:move:down', 'd:move:right', 'd:atk', 'd:xfer', 'd:heal', 'd:upg', 'd:pass', 'd:target'];
const CUSTOM = ['p:name', 'p:art', 'p:artrm', 'p:themebtn'];

test('lobby and scheduled dashboards: customisation buttons only, no action buttons', async () => {
  at('2026-12-07T10:00:00'); const e = await make();
  let pl = new Map(); const s = fake(e);
  for (const status of ['lobby', 'scheduled']) {
    e.state.status = status; const got = ids(s.payload(1));
    for (const c of CUSTOM) assert.ok(got.includes(c), `${status}: ${c}`);
    for (const a of ACTIONS) assert.ok(!got.includes(a), `${status}: no ${a}`);
  }
});

test('briefing dashboard: still no action buttons, customisation kept', async () => {
  at('2026-12-07T21:00:00'); const e = await make(); await e.start({});
  at('2026-12-08T10:00:00'); e.state.status = 'briefing';
  const got = ids(fake(e).payload(1));
  for (const a of ACTIONS) assert.ok(!got.includes(a), a);
  for (const c of CUSTOM) assert.ok(got.includes(c), c);
});

test('active: action buttons appear, stay enabled outside the window, and clicks are rejected by the window check', async () => {
  at('2026-12-07T21:00:00'); const e = await make(); await e.start({});
  at('2026-12-08T18:00:10'); await e.tick(); assert.equal(e.state.status, 'active');
  const s = fake(e);
  let pl = s.payload(1);
  for (const a of ACTIONS.filter((x) => x !== 'd:target')) { assert.ok(ids(pl).includes(a), a); assert.ok(!dis(pl, a), `${a} enabled in window`); }
  at('2026-12-08T21:00:00'); // window closed
  pl = s.payload(1);
  for (const a of ACTIONS.filter((x) => x !== 'd:target')) { assert.ok(ids(pl).includes(a), `${a} still there`); assert.ok(!dis(pl, a), `${a} still enabled`); }
  const r = await e.pass('u1');
  assert.equal(r.ok, false); assert.match(r.msg, /Outside the operation window/);
  for (const c of CUSTOM) assert.ok(ids(pl).includes(c), c);
});

test('active: a juror sees the vote dropdown and no action buttons; at most 5 component rows', async () => {
  at('2026-12-07T21:00:00'); const e = await make(); await e.start({});
  at('2026-12-08T18:00:10'); await e.tick();
  e.players.get('u2').alive = false; e.players.get('u2').hearts = 0;
  const s = fake(e), pl = s.payload(2), got = ids(pl);
  assert.ok(got.includes('d:vote')); for (const a of ACTIONS) assert.ok(!got.includes(a), a);
  assert.ok(pl.components.length <= 5);
  assert.ok(s.payload(1).components.length <= 5);
});

test('dashboard thread is created at assignRoom, not at map release', async () => {
  const calls = [];
  const rec = { n: 1, channel: 'c1', uid: null };
  const s = { infra: { rooms: [rec] }, released: false, guild: { channels: { fetch: async () => ({ permissionOverwrites: { set: async () => {} } }) } },
    _roomOv: async () => [], room(n) { return this.infra.rooms[n - 1]; }, ensureDashThread: async (n) => { calls.push(n); }, saveInfra() {}, markJury() {}, touch() {},
    queueRename() {}, queueProfile() {}, art: { load: async () => {} }, error() {} };
  await RoomMethods.prototype.assignRoom.call(s, 1, 'u1');
  assert.deepEqual(calls, [1], 'created while the game is not released');
});

test('a failed dashboard thread does not fail the join', async () => {
  const rec = { n: 1, channel: 'c1', uid: null }; let logged = 0;
  const s = { infra: { rooms: [rec] }, guild: { channels: { fetch: async () => ({ permissionOverwrites: { set: async () => {} } }) } },
    _roomOv: async () => [], room(n) { return this.infra.rooms[n - 1]; }, ensureDashThread: async () => { throw new Error('boom'); }, saveInfra() {}, markJury() {}, touch() {},
    queueRename() {}, queueProfile() {}, art: { load: async () => {} }, error() { logged++; } };
  await RoomMethods.prototype.assignRoom.call(s, 1, 'u1');
  assert.equal(rec.uid, 'u1'); assert.equal(logged, 1);
});
