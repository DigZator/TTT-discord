import "./strict.mjs";
// Tests for the colour table, the jury reminder, the recap and the join slot. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { TANK_COLORS, colorForSlot, textOn, embedColor } from '../src/engine/colors.js';
import { buildRecap, formatRecap } from '../src/engine/recap.js';
import { renderBoard, renderRange, THEMES } from '../src/render/board.js';
import { renderLegend } from '../src/render/legend.js';

const TZ = 'America/New_York';
const at = (iso) => { Settings.now = () => Date.now(); const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }),
  createPlayer: async () => {}, savePlayer() {}, saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
async function make(n = 3) {
  const posts = [];
  const e = new Engine(store(), { tz: TZ, announce: async (t, o = {}) => { posts.push({ t, ch: o.channel ?? 'killfeed', mention: o.mention }); }, minPlayers: 2, maxPlayers: n || 3 });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i);
  return { e, posts };
}
/** Active game, Tuesday 18:00 passed; u3 is eliminated (a juror); u1 and u2 are alive and active. */
async function activeWithJuror() {
  at('2026-12-07T21:30:00');
  const { e, posts } = await make(3); await e.start({});
  at('2026-12-08T18:00:10'); await e.tick();
  assert.equal(e.state.status, 'active');
  await e.adminEliminate('u3');
  await e.pass('u1'); await e.pass('u2');
  at('2026-12-08T20:00:10'); await e.tick();
  posts.length = 0;
  return { e, posts };
}

test('colour table: 16 unique colours, slots wrap, labels readable', () => {
  assert.equal(TANK_COLORS.length, 16);
  assert.equal(new Set(TANK_COLORS.map((c) => c.hex)).size, 16);
  assert.equal(new Set(TANK_COLORS.map((c) => c.name)).size, 16);
  assert.equal(colorForSlot(1).name, 'White'); assert.equal(colorForSlot(2).name, 'Gray'); assert.equal(colorForSlot(15).name, 'Pink'); assert.equal(colorForSlot(16).name, 'Light Gray'); assert.equal(colorForSlot(17).name, 'White');
  assert.equal(textOn('#F9FFFE'), '#111111'); assert.equal(textOn('#1D1D21'), '#ffffff');
  assert.notEqual(embedColor(colorForSlot(4)), 0, 'pure black is nudged so Discord still shows a stripe');
});

test('join records the slot in the event log', async () => {
  const { e } = await make(0);
  await e.join('u9', 'Nine', 5);
  assert.equal(e.events.find((ev) => ev.type === 'player.join' && ev.uid === 'u9').slot, 5);
});

test('schedule: jury reminder is the optional third number and obeys the collision rules', async () => {
  at('2026-12-07T15:00:00'); const { e } = await make(2);
  assert.equal(e.sch.remindJury, 15);
  assert.ok(e._events().some(([m, n]) => n === 'remind_jury' && m === 18 * 60 - 10 - 15), 'default: 15 min before the 17:50 tally');
  assert.ok((await e.setSchedule({ remindJury: 20 })).ok); assert.equal(e.sch.remindJury, 20);
  assert.ok(e._events().some(([m, n]) => n === 'remind_jury' && m === 18 * 60 - 10 - 20));
  // same minute as the opening reminder (18:00 - 20 = 17:40; tally 10, jury 10 -> 17:40)
  assert.equal((await e.setSchedule({ remindJury: 10 })).ok, false);
  assert.equal((await e.setSchedule({ remindJury: 2000 })).ok, false, 'out of range');
  assert.equal((await e.setSchedule({ remindJury: 0 })).ok, true);
  assert.ok(!e._events().some(([, n]) => n === 'remind_jury'), '0 turns it off');
  assert.equal((await e.setSchedule({ windowStart: '00:30', remindJury: 25, tally: 10 })).ok, false, 'would fall before midnight');
  // editing only the tally must not be blocked by an inherited jury reminder that now clashes: it is skipped with a note
  const r = await e.setSchedule({ remindJury: 15 }); assert.ok(r.ok);
  const t5 = await e.setSchedule({ tally: 5 }); assert.ok(t5.ok); assert.match(t5.msg, /jury reminder .* skipped/);
  assert.ok(!e._events().some(([, n]) => n === 'remind_jury'));
});

test('jury reminder: pings the juror who has not voted, stays silent once everyone has', async () => {
  const { e, posts } = await activeWithJuror();
  at('2026-12-09T17:35:10'); await e.tick();
  const r = posts.find((p) => p.ch === 'jury');
  assert.ok(r, 'reminder posted in #jury'); assert.deepEqual(r.mention, ['u3']); assert.match(r.t, /<@u3>/); assert.match(r.t, /closes in 15 minutes/);

  const b = await activeWithJuror();
  assert.ok((await b.e.vote('u3', 'u1')).ok);
  at('2026-12-09T17:35:10'); await b.e.tick();
  assert.ok(!b.posts.some((p) => p.ch === 'jury'), 'nobody left to remind');
});

test('jury reminder is skipped when late or when voting has already closed', async () => {
  const { e, posts } = await activeWithJuror();
  at('2026-12-09T17:50:10'); await e.tick(); // the bot "woke up" after the reminder time and the tally
  assert.ok(!posts.some((p) => p.ch === 'jury'));
});

test('recap: standings, kill order and votes by round, with no Discord ids', async () => {
  const { e } = await activeWithJuror();
  assert.ok((await e.vote('u3', 'u1')).ok);
  await e.adminEliminate('u2'); // u1 wins
  assert.equal(e.state.status, 'ended');
  const r = buildRecap(e);
  assert.equal(r.kind, 'solo'); assert.deepEqual(r.winners, ['T1']);
  assert.deepEqual(r.standings.map((s) => s.name), ['T1', 'T2', 'T3']);
  assert.deepEqual(r.kills.map((k) => k.victim), ['T3', 'T2']);
  assert.equal(r.rounds.length, 1); assert.deepEqual(r.rounds[0].votes, [{ voter: 'T3', target: 'T1' }]);
  const text = formatRecap(r).join('\n');
  assert.match(text, /T1 won/); assert.match(text, /Jury votes/); assert.match(text, /T3 → T1/);
  assert.ok(!/\bu\d\b/.test(text), 'no Discord ids in the recap'); assert.ok(formatRecap(r).every((t) => t.length <= 2000));
});

test('recap of a host-ended game has no winner', async () => {
  at('2026-12-07T21:30:00'); const { e } = await make(3); await e.start({});
  at('2026-12-08T18:00:10'); await e.tick(); await e.endGame();
  const r = buildRecap(e); assert.equal(r.kind, 'host'); assert.deepEqual(r.winners, []);
  assert.match(formatRecap(r)[0], /No points were awarded/);
});

test('renderers produce PNGs for all 16 tanks on every theme, plain and with a range', () => {
  const colors = new Map(), players = TANK_COLORS.map((c, i) => { colors.set(`t${i}`, c); return { id: `t${i}`, name: c.name, x: i % 8, y: Math.floor(i / 8) * 2 }; });
  for (const theme of Object.keys(THEMES)) {
    assert.ok(renderBoard(players, { grid: 16, colors, theme }).length > 1000);
    for (const me of [players[3], players[0]]) assert.ok(renderRange(players, { ...me, range: 3 }, null, 16, colors, theme).length > 1000);
  }
  assert.ok(renderLegend(players.map((p) => ({ name: p.name, username: 'x', color: colors.get(p.id), alive: true }))).length > 1000);
});
