import "./strict.mjs";
// Engine lifecycle tests with a fake store and a controllable clock. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';

const TZ = 'America/New_York';
const at = (iso) => { Settings.now = () => Date.now(); const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }),
  createPlayer: async () => {}, savePlayer() {}, saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });

async function make(n = 3, max = 3) {
  const posts = [], hooks = { map: 0 };
  const e = new Engine(store(), { tz: TZ, announce: async (t, o = {}) => { posts.push({ t, ch: o.channel ?? 'killfeed' }); }, minPlayers: 2, maxPlayers: max });
  await e.init();
  e.hooks = { mapRelease: () => { hooks.map++; } };
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`);
  return { e, posts, hooks };
}
const tick = (e) => e.tick();

test('start before 8 PM schedules; map opens at 8 PM; activation is the next 6 PM without AP', async () => {
  at('2026-12-07T15:00:00'); // Monday 3 PM
  const { e, posts, hooks } = await make();
  assert.equal((await e.start({})).code, undefined);
  assert.equal(e.state.status, 'scheduled');
  assert.ok(e.players.get('u1').x == null, 'positions hidden while scheduled');
  assert.match((await e.move('u1', 'up')).msg, /scheduled/);

  at('2026-12-07T19:59:00'); await tick(e); assert.equal(e.state.status, 'scheduled');
  at('2026-12-07T20:00:05'); await tick(e);
  assert.equal(e.state.status, 'briefing'); assert.equal(hooks.map, 1);
  for (const p of e.players.values()) { assert.ok(p.x != null); assert.equal(p.ap, 2); assert.equal(p.hearts, 3); }
  assert.match((await e.move('u1', 'up')).msg, /unlock/);
  assert.equal(e.nextEventTime().setZone(TZ).toFormat('ccc HH:mm'), 'Tue 18:00');

  at('2026-12-08T17:40:10'); await tick(e);
  assert.ok(posts.some((p) => /opens in 20 minutes/.test(p.t)), 'reminder in briefing');
  at('2026-12-08T17:50:10'); await tick(e); assert.equal(e.state.status, 'briefing');
  at('2026-12-08T18:00:10'); await tick(e);
  assert.equal(e.state.status, 'active');
  for (const p of e.players.values()) assert.equal(p.ap, 2, 'first 6 PM grants no AP');
  assert.equal(e.state.voteOpen, true); assert.equal(e.day(), 1);
  assert.ok((await e.pass('u1')).ok);

  at('2026-12-08T19:50:05'); await tick(e);
  assert.ok(posts.some((p) => /closes in 10 minutes/.test(p.t)));
  at('2026-12-08T20:00:05'); await tick(e); // penalty: u2,u3 lose a heart
  assert.equal(e.players.get('u1').hearts, 3); assert.equal(e.players.get('u2').hearts, 2);

  at('2026-12-09T18:00:05'); await tick(e); // second 6 PM: +1 AP
  assert.equal(e.players.get('u1').ap, 3); assert.equal(e.day(), 2);
});

test('start at or after 8 PM opens the map immediately', async () => {
  at('2026-12-07T21:30:00');
  const { e, hooks } = await make();
  await e.start({});
  assert.equal(e.state.status, 'briefing'); assert.equal(hooks.map, 1);
  assert.equal(e.nextEventTime().setZone(TZ).toFormat('ccc HH:mm'), 'Tue 18:00');
});

test('1 AM start: map opens 8 PM same day, activation next day 6 PM', async () => {
  at('2026-12-08T01:00:00');
  const { e } = await make(); await e.start({});
  assert.equal(e.state.status, 'scheduled');
  at('2026-12-08T20:00:01'); await tick(e);
  assert.equal(e.nextEventTime().setZone(TZ).toFormat('ccc HH:mm'), 'Wed 18:00');
});

test('fewer than max players needs confirmation; below minimum is refused', async () => {
  at('2026-12-07T15:00:00');
  const a = await make(2, 15);
  assert.equal((await a.e.start({})).code, 'confirm-start');
  assert.ok((await a.e.start({ confirmed: true })).ok);
  const b = await make(1, 15);
  assert.equal((await b.e.start({ confirmed: true })).ok, false);
});

test('pause across the map release: the map opens as soon as the game resumes', async () => {
  at('2026-12-07T15:00:00');
  const { e } = await make(); await e.start({});
  at('2026-12-07T19:00:00'); await e.pause();
  at('2026-12-07T22:00:00'); await tick(e); assert.equal(e.state.status, 'scheduled', 'frozen while paused');
  await e.resume(); await tick(e);
  assert.equal(e.state.status, 'briefing');
});

test('briefing whose first window passed during a pause activates on resume', async () => {
  at('2026-12-07T21:00:00');
  const { e } = await make(); await e.start({});
  at('2026-12-08T10:00:00'); await e.pause();
  at('2026-12-08T19:00:00'); await e.resume(); await tick(e);
  assert.equal(e.state.status, 'active');
});

test('paused at 6:30 PM, resumed 9:00 PM: window is closed, no actions, penalty skipped', async () => {
  at('2026-12-07T21:00:00');
  const { e, posts } = await make(); await e.start({});
  at('2026-12-08T18:00:05'); await tick(e); assert.equal(e.state.status, 'active');
  at('2026-12-08T18:30:00'); await e.pause();
  at('2026-12-08T21:00:00'); await e.resume(); await tick(e);
  assert.equal(e.inWindow(), false);
  assert.match((await e.pass('u1')).msg, /Outside the operation window/);
  for (const p of e.players.values()) assert.equal(p.hearts, 3, 'no penalty for a window that was paused');
  assert.ok(posts.some((x) => /skipped/.test(x.t)));
  at('2026-12-09T18:00:05'); await tick(e); // next day proceeds normally
  assert.equal(e.inWindow(), true); assert.ok((await e.pass('u1')).ok);
});

test('paused before the window, resumed inside it: AP is caught up and the window is open', async () => {
  at('2026-12-07T21:00:00');
  const { e } = await make(); await e.start({});
  at('2026-12-08T18:00:05'); await tick(e);
  at('2026-12-09T17:00:00'); await tick(e); await e.pause();
  const before = e.players.get('u1').ap;
  at('2026-12-09T18:30:00'); await e.resume(); await tick(e);
  assert.equal(e.players.get('u1').ap, before + 1);
  assert.equal(e.inWindow(), true); assert.ok((await e.pass('u1')).ok);
});

test('schedule is editable: window, reminders, tally and map release', async () => {
  at('2026-12-07T10:00:00');
  const { e, posts } = await make(); 
  assert.equal((await e.setSchedule({ windowStart: '25:00' })).ok, false);
  assert.equal((await e.setSchedule({ windowStart: '20:00', windowEnd: '19:00' })).ok, false);
  assert.equal((await e.setSchedule({ remindClose: 500 })).ok, false);
  assert.ok((await e.setSchedule({ windowStart: '19:00', windowEnd: '21:30', remindOpen: 30, remindClose: 15, tally: 5, mapRelease: '21:00' })).ok);
  assert.equal(e.windowText(), '7:00–9:30 PM'); assert.equal(e.mapText(), '9:00 PM');
  await e.start({ confirmed: true });
  at('2026-12-07T20:59:59'); await tick(e); assert.equal(e.state.status, 'scheduled');
  at('2026-12-07T21:00:05'); await tick(e); assert.equal(e.state.status, 'briefing');
  assert.equal(e.nextEventTime().setZone(TZ).toFormat('ccc HH:mm'), 'Tue 19:00');
  at('2026-12-08T18:30:05'); await tick(e); assert.ok(posts.some((x) => /opens in 30 minutes/.test(x.t)));
  at('2026-12-08T19:00:05'); await tick(e); assert.equal(e.state.status, 'active');
  assert.equal(e.inWindow(), true);
  at('2026-12-08T21:15:05'); await tick(e); assert.ok(posts.some((x) => /closes in 15 minutes/.test(x.t)));
  at('2026-12-08T21:30:05'); await tick(e); assert.equal(e.inWindow(), false);
  await e.newGame(); assert.equal(e.sch.windowStart, '19:00', 'schedule survives a reset');
});

test('briefing: removing a player frees the slot and never ends the game', async () => {
  at('2026-12-07T21:00:00');
  const { e } = await make(); await e.start({});
  await e.removePlayer('u1'); await e.removePlayer('u2');
  assert.equal(e.state.status, 'briefing'); assert.equal(e.players.size, 1);
});

test('jury bonus announcement is anonymous and silent when nobody earned it', async () => {
  at('2026-12-07T21:00:00');
  const { e, posts } = await make(); await e.start({});
  at('2026-12-08T18:00:05'); await tick(e);
  at('2026-12-09T18:00:05'); await tick(e);
  assert.ok(!posts.some((p) => /jury has spoken/i.test(p.t)));
  at('2026-12-10T17:55:00'); await tick(e); // tally already ran
  e.state.pendingBonus = { u1: 2 };
  at('2026-12-10T18:00:05'); await tick(e);
  const line = posts.find((p) => /jury has spoken/i.test(p.t));
  assert.ok(line && line.ch === 'killfeed'); assert.match(line.t, /Others may have too/);
  assert.ok(!posts.some((p) => /T1/.test(p.t) && /jury/i.test(p.t)), 'no names');
});

test('host triggers: release map and activate', async () => {
  at('2026-12-07T15:00:00');
  const { e } = await make(); await e.start({});
  assert.ok((await e.trigger('map')).ok); assert.equal(e.state.status, 'briefing');
  assert.ok((await e.trigger('activate')).ok); assert.equal(e.state.status, 'active');
  assert.equal((await e.trigger('map')).ok, false);
});

test('join uses the account username; tank names are validated, unique, changeable and reset-able', async () => {
  at('2026-12-07T15:00:00');
  const posts = [], e = new Engine(store(), { tz: TZ, announce: async (t) => { posts.push(t); }, minPlayers: 2, maxPlayers: 15 });
  await e.init(); let renamed = 0; e.hooks = { renamed: () => renamed++ };
  assert.match((await e.join('u1', 'rahul_92')).msg, /rahul_92/);
  await e.join('u2', 'asha');
  assert.equal(e.players.get('u1').name, 'rahul_92'); assert.equal(e.players.get('u1').username, 'rahul_92');
  assert.equal((await e.setTankName('u1', 'ab')).ok, false, 'too short');
  assert.equal((await e.setTankName('u1', 'x'.repeat(17))).ok, false, 'too long');
  assert.equal((await e.setTankName('u1', '@everyone!')).ok, false, 'bad characters');
  assert.ok((await e.setTankName('u1', '  Iron   Bear ')).ok); assert.equal(e.players.get('u1').name, 'Iron Bear');
  assert.equal((await e.setTankName('u2', 'iron bear')).ok, false, 'unique, case-insensitive');
  assert.ok((await e.setTankName('u1', 'Steel Fox')).ok, 'names can change (never locked)');
  await e.start({ confirmed: true }); await e.trigger('map');
  assert.ok((await e.setTankName('u1', 'Rust Hound')).ok, 'still editable after the map opens');
  assert.ok((await e.setTankName('u1', '')).ok); assert.equal(e.players.get('u1').name, 'rahul_92', 'empty resets to the username');
  assert.ok(renamed >= 4);
  // replacing the account keeps a chosen tank name, and a default name follows the new username
  await e.setTankName('u2', 'Blue Wolf');
  await e.replacePlayer('u2', 'u9', 'newguy');
  assert.equal(e.players.get('u9').name, 'Blue Wolf'); assert.equal(e.players.get('u9').username, 'newguy');
  await e.replacePlayer('u1', 'u8', 'other_acct'); assert.equal(e.players.get('u8').name, 'other_acct');
});

test('display art is centre-cropped to 128x128 PNG and bad files are rejected', async () => {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const { Art } = await import('../src/art/art.js');
  const art = new Art({}), c = createCanvas(300, 200); c.getContext('2d').fillRect(0, 0, 300, 200);
  const out = await loadImage(await art.process(c.toBuffer('image/png')));
  assert.equal(out.width, 128); assert.equal(out.height, 128);
  await assert.rejects(() => art.process(Buffer.from('not an image')), /not a readable image/);
  const tiny = createCanvas(16, 16); await assert.rejects(() => art.process(tiny.toBuffer('image/png')), /too small/);
});

// ---------- scoring (plan section 9, with the "no placement points under peace" decision) ----------
async function game(n) {
  at('2026-12-07T21:00:00');
  const scores = [], posts = [], s = store(); s.addScores = (rows) => scores.push(...rows);
  const e = new Engine(s, { tz: TZ, announce: async (t, o = {}) => { posts.push({ t, ch: o.channel ?? 'killfeed' }); }, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`);
  await e.start({}); at('2026-12-08T18:00:05'); await e.tick(); // first window opens
  return { e, scores, posts };
}
const pts = (scores) => Object.fromEntries(scores.map(([id, , v, p]) => [id, v + p]));

test('solo winner scores placement points only (100 / 50 / 25 ...)', async () => {
  const { e, scores } = await game(4);
  await e.adminEliminate('u4'); await e.adminEliminate('u3'); await e.adminEliminate('u2');
  assert.equal(e.state.status, 'ended');
  assert.equal(pts(scores).u1, 100); assert.equal(scores.find((r) => r[0] === 'u1')[2], 0, 'no separate victory points');
  assert.equal(pts(scores).u3, 25); assert.equal(pts(scores).u2, 50); assert.equal(pts(scores).u4, 12);
});

test('World Peace: survivors split 60; nobody gets placement points, not even earlier eliminations', async () => {
  const { e, scores, posts } = await game(4);
  for (const id of ['u1', 'u2', 'u3']) e.players.get(id).hearts = 4;
  at('2026-12-08T18:30:00'); await e.adminEliminate('u4');
  assert.ok((await e.declarePeace('u1')).ok);
  at('2026-12-11T18:35:00'); await e.tick();
  assert.equal(e.state.status, 'ended');
  assert.deepEqual(pts(scores), { u1: 20, u2: 20, u3: 20, u4: 0 });
  assert.ok(scores.every((r) => r[3] === 0), 'no placement points under peace');
  assert.ok(posts.some((p) => /No placement points are awarded when World Peace holds/.test(p.t)));
});

test('World Peace with two survivors: 30 each', async () => {
  const { e, scores } = await game(3);
  for (const id of ['u1', 'u2']) e.players.get(id).hearts = 4;
  at('2026-12-08T18:30:00'); await e.adminEliminate('u3');
  await e.declarePeace('u1'); at('2026-12-11T18:35:00'); await e.tick();
  assert.deepEqual(pts(scores), { u1: 30, u2: 30, u3: 0 });
});

test('collective loss: the penalty wipes everyone and nobody scores', async () => {
  const { e, scores } = await game(3);
  for (const p of e.players.values()) p.hearts = 1;
  at('2026-12-08T20:00:05'); await e.tick();
  assert.equal(e.state.status, 'ended');
  assert.deepEqual(pts(scores), { u1: 0, u2: 0, u3: 0 });
});

test('penalty eliminating several tanks together: they share the best rank; the survivor wins solo', async () => {
  const { e, scores } = await game(4);
  for (const id of ['u2', 'u3', 'u4']) e.players.get(id).hearts = 1;
  await e.pass('u1');
  at('2026-12-08T20:00:05'); await e.tick();
  assert.equal(e.state.status, 'ended');
  assert.deepEqual(pts(scores), { u1: 100, u2: 50, u3: 50, u4: 50 }, 'u2-u4 were eliminated together and share rank 2');
});

test('penalty leaving two tanks does not end the game; tanks lost together still share a rank', async () => {
  const { e } = await game(4);
  for (const id of ['u3', 'u4']) e.players.get(id).hearts = 1;
  await e.pass('u1'); await e.pass('u2');
  at('2026-12-08T20:00:05'); await e.tick();
  assert.equal(e.state.status, 'active');
  assert.equal(e.players.get('u3').placement, 3); assert.equal(e.players.get('u4').placement, 3);
});

test('a successful attack rejects pending peace', async () => {
  const { e } = await game(3);
  at('2026-12-08T18:30:00'); await e.adminEliminate('u3'); await e.declarePeace('u1');
  assert.equal(e.state.peaceActive, true);
  const a = e.players.get('u1'), b = e.players.get('u2'); b.x = a.x; b.y = (a.y + 1) % 16; a.ap = 3;
  assert.ok((await e.attack('u1', 'u2')).ok);
  assert.equal(e.state.peaceActive, false);
});

test('schedule: same-minute events are rejected (tally 0 would skip the AP grant)', async () => {
  at('2026-12-07T15:00:00');
  const { e } = await make();
  assert.equal((await e.setSchedule({ tally: 0 })).ok, false);
  assert.equal((await e.setSchedule({ remindOpen: 10 })).ok, false); // equals the tally minute
  assert.equal((await e.setSchedule({ remindClose: 0 })).ok, false);
  assert.equal((await e.setSchedule({ tally: 5 })).ok, true);
});

test('store gets a state getter so a queued save writes the current state after a reset', async () => {
  at('2026-12-07T15:00:00');
  let saved; const s = store(); s.saveState = (x) => { saved = x; };
  const e = new Engine(s, { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: 3 });
  await e.init(); e.hooks = {};
  e._saveState(); e.state = { ...e.state, status: 'reset-marker' };
  assert.equal(typeof saved, 'function'); assert.equal(saved().status, 'reset-marker');
});
