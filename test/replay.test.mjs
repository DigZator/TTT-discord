// Phase 2: replay JSON. Built only from the event history, verified by rebuilding the final state from start + events.
import './strict.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime, Settings } from 'luxon';
import { Engine } from '../src/engine/index.js';
import { buildReplay, rebuildFinal, diffStates, stateChecksum, stringifyReplay, effectiveTimes, REPLAY_FORMAT } from '../src/replay/export.js';
import { fold } from '../src/replay/reducer.js';

const TZ = 'America/New_York';
const at = (iso) => { const ms = DateTime.fromISO(iso, { zone: TZ }).toMillis(); Settings.now = () => ms; };
const store = () => ({ load: async () => ({ players: [], votes: {}, state: null, infra: null }), createPlayer: async () => {}, savePlayer() {}, saveState() {}, log() {}, addScores() {}, addVote() {}, archivePlayer() {}, archiveGame: async () => {} });
// Hand-placing a tank: any other living tank already on that tile is first moved to a free one, so random spawns cannot collide (EN-23).
const place = (e, uid, x, y) => {
  const p = e.players.get(uid), size = e.gridSize();
  for (const o of e.players.values()) {
    if (o === p || !o.alive || o.x !== x || o.y !== y) continue;
    const taken = new Set([...e.players.values()].filter((q) => q.alive && q.x != null).map((q) => `${q.x},${q.y}`)); taken.add(`${x},${y}`);
    outer: for (let yy = size - 1; yy >= 0; yy--) for (let xx = size - 1; xx >= 0; xx--) if (!taken.has(`${xx},${yy}`)) { o.x = xx; o.y = yy; break outer; }
  }
  p.x = x; p.y = y; e._flush('test');
};
const setAp = (e, uid, n) => { e.players.get(uid).ap = n; e._flush('test'); };

async function lobby(n) {
  at('2026-12-07T15:00:00');
  const e = new Engine(store(), { tz: TZ, announce: async () => {}, minPlayers: 2, maxPlayers: n });
  await e.init(); e.hooks = {};
  for (let i = 1; i <= n; i++) await e.join(`u${i}`, `T${i}`, i); // slot = room number
  return e;
}
async function active(n) {
  const e = await lobby(n);
  at('2026-12-07T21:00:00'); await e.start({}); at('2026-12-08T18:00:10'); await e.tick();
  assert.equal(e.state.status, 'active'); return e;
}
const kill = async (e, by, target, times = 3) => { for (let i = 0; i < times; i++) assert.ok((await e.attack(by, target)).ok, `${by} attacks ${target}`); };
const build = (e, extra = {}) => e.buildReplay({ now: new Date('2026-12-20T00:00:00Z'), ...extra });

// A full scripted game: 6 tanks; day 1 three eliminations, jury votes (one that will not count), a tally and bonus AP,
// a shifted pause, a schedule change, and a solo victory.
async function fullGame() {
  const e = await active(6);
  [['u1', 2, 2], ['u2', 2, 3], ['u3', 3, 2], ['u4', 2, 1], ['u5', 3, 3], ['u6', 9, 9]].forEach(([u, x, y]) => place(e, u, x, y));
  setAp(e, 'u1', 40);
  await kill(e, 'u1', 'u2'); await kill(e, 'u1', 'u3'); await kill(e, 'u1', 'u4');
  at('2026-12-08T18:30:00');
  assert.ok((await e.vote('u2', 'u5')).ok); assert.ok((await e.vote('u3', 'u1')).ok); assert.ok((await e.vote('u4', 'u1')).ok);
  await kill(e, 'u1', 'u5');                                      // u5 dies after u2 voted for it: that vote will not count
  at('2026-12-08T18:45:00'); assert.ok((await e.vote('u5', 'u1')).ok);
  assert.equal((await e.move('u1', 'right', 3)).ok, true);
  at('2026-12-08T20:00:05'); await e.tick();                      // penalty: u6 did nothing
  at('2026-12-09T17:50:05'); await e.tick();                      // tally
  at('2026-12-09T18:00:05'); await e.tick();                      // daily: u1 gets 1 + 1 bonus
  at('2026-12-09T18:30:00'); await e.pause(); at('2026-12-09T19:00:00'); await e.resume({ mode: 'shift' });
  at('2026-12-09T19:10:00'); assert.ok((await e.setSchedule({ remindClose: 5 }, { confirmed: true })).ok);
  place(e, 'u6', 6, 2); place(e, 'u1', 5, 2);                      // range 2: u6 at distance 1
  await kill(e, 'u1', 'u6', e.players.get('u6').hearts);          // solo victory
  assert.equal(e.state.status, 'ended'); return e;
}

test('a finished game exports, verifies, and carries every section', async () => {
  const e = await fullGame(), r = build(e);
  assert.equal(r.ok, true, r.mismatches.join('; ')); assert.deepEqual(r.mismatches, []);
  const { header, schedule, start, events, jury, final } = r.replay;
  assert.equal(header.format, REPLAY_FORMAT); assert.equal(header.status, 'ended'); assert.equal(header.resultType, 'solo'); assert.equal(header.complete, true);
  assert.match(header.gameId, /^ttt-\d{8}T\d{6}Z$/); assert.equal(r.filename, `replay-${header.gameId}.json`);
  assert.equal(header.timeZone, TZ); assert.equal(header.grid, e.state.grid); assert.equal(header.playerCount, 6);
  assert.equal(header.events.count, e.events.length); assert.equal(header.events.lastSeq, e.evSeq); assert.deepEqual(header.events.gaps, []);
  assert.equal(header.rules.jury.votesPerBonusAP, 3); assert.deepEqual(header.rules.rangeThresholdsCumulativeAP, [2, 5, 9, 14, 20]);
  assert.deepEqual(events.map((x) => x.seq), e.events.map((x) => x.seq), 'every event, in seq order');
  assert.deepEqual(events, JSON.parse(JSON.stringify(e.events)), 'verbatim');
  assert.ok(events.some((x) => x.type === 'move.step') && events.some((x) => x.type === 'sched.run'));
  assert.ok(start && start.seq === e.events.find((x) => x.type === 'game.map').seq);
  assert.equal(schedule.initial.source, 'game.start'); assert.equal(schedule.initial.windowStart, '18:00');
  assert.deepEqual(schedule.timeline.map((t) => t.kind), ['pause', 'resume', 'schedule.change']);
  assert.ok(jury.length === 1 && final.complete && final.verification.ok);
});

test('start: every tank with id, name, spawn tile, hearts, AP, range, invested and colour', async () => {
  const e = await fullGame(), { start } = build(e).replay;
  assert.equal(start.players.length, 6);
  const tiles = new Set(start.players.map((p) => p.tile)); assert.equal(tiles.size, 6, 'unique spawn tiles');
  for (const p of start.players) {
    assert.equal(p.hearts, 3); assert.equal(p.ap, 2); assert.equal(p.range, 2); assert.equal(p.invested, 0); assert.equal(p.alive, true);
    assert.match(p.tile, /^[A-P]\d{1,2}$/); assert.match(p.colour.hex, /^#[0-9A-F]{6}$/i); assert.ok(p.name.startsWith('T') && p.id.startsWith('u') && p.slot);
  }
  assert.deepEqual(start.players.map((p) => p.slot), [1, 2, 3, 4, 5, 6]);
  assert.equal(start.state.status, 'briefing'); assert.equal(start.state.round, 1);
});

test('jury entry: jurors, each vote, counts, bonus, the vote that did not count, and where the bonus landed', async () => {
  const e = await fullGame(), j = build(e).replay.jury[0], id = (n) => `u${n}`;
  assert.equal(j.complete, true); assert.equal(j.round, 1); assert.ok(j.tallyAt && j.tallySeq);
  assert.deepEqual(j.jurors.map((x) => x.id).sort(), ['u2', 'u3', 'u4', 'u5']);
  const by = Object.fromEntries(j.votes.map((v) => [v.juror, v]));
  assert.equal(by.u2.target, 'u5'); assert.equal(by.u2.counted, false); assert.equal(by.u2.targetName, 'T5'); assert.ok(by.u2.castSeq);
  for (const u of ['u3', 'u4', 'u5']) { assert.equal(by[u].target, 'u1'); assert.equal(by[u].counted, true); }
  assert.deepEqual(j.counts, [{ target: 'u1', targetName: 'T1', votes: 3, bonusAP: 1 }]);
  assert.deepEqual(j.voidedVotes, [{ juror: 'u2', jurorName: 'T2', target: 'u5', targetName: 'T5', reason: 'target-not-alive-at-tally' }]);
  assert.deepEqual(j.bonusEarned, { u1: 1 }); assert.deepEqual(j.bonusApplied.byTank, { u1: 1 });
  assert.equal(e.events.find((x) => x.seq === j.bonusApplied.seq).type, 'ap.daily');
  void id;
});

test('a juror who did not vote is listed with voted:false', async () => {
  const e = await active(6);
  [['u1', 2, 2], ['u2', 2, 3], ['u3', 3, 2], ['u4', 9, 9], ['u5', 9, 0], ['u6', 0, 9]].forEach(([u, x, y]) => place(e, u, x, y));
  setAp(e, 'u1', 10); await kill(e, 'u1', 'u2'); await kill(e, 'u1', 'u3');
  at('2026-12-08T18:30:00'); assert.ok((await e.vote('u2', 'u1')).ok);
  at('2026-12-09T17:50:05'); await e.tick();
  const j = build(e).replay.jury[0], by = Object.fromEntries(j.votes.map((v) => [v.juror, v]));
  assert.equal(by.u3.voted, false); assert.equal(by.u3.target, null); assert.equal(by.u3.counted, false); assert.equal(by.u3.castSeq, undefined);
  assert.deepEqual(j.counts, [{ target: 'u1', targetName: 'T1', votes: 1, bonusAP: 0 }]);
});

test('final: standings, scores and a checksum that matches the live game', async () => {
  const e = await fullGame(), { final } = build(e).replay;
  assert.equal(final.resultType, 'solo'); assert.equal(final.standings[0].id, 'u1'); assert.equal(final.standings[0].placement, 1);
  assert.deepEqual(final.standings.map((s) => s.placement), [1, 2, 3, 4, 5, 6]);
  assert.equal(final.standings.at(-1).id, 'u2', 'first eliminated is last');
  assert.equal(final.scores.length, 6); assert.ok(final.scores[0].total > 0);
  assert.equal(final.checksum, stateChecksum(e.players.values(), e.state));
  assert.equal(final.verification.liveChecksum, final.checksum);
});

test('the file reads back: parsed JSON rebuilds the live final state exactly (start + events only)', async () => {
  const e = await fullGame(), r = build(e), back = JSON.parse(stringifyReplay(r.replay));
  assert.deepEqual(back, JSON.parse(JSON.stringify(r.replay)));
  assert.deepEqual(diffStates(rebuildFinal(back), { players: [...e.players.values()], state: e.state }), []);
  assert.equal(stateChecksum(rebuildFinal(back).players.values(), rebuildFinal(back).state), back.final.checksum);
  assert.equal(stringifyReplay(r.replay).split('\n').filter((l) => l.startsWith('  {"v":2')).length, e.events.length, 'one event per line');
});

test('a mismatch fails the export: unlogged drift in the live game is caught and named', async () => {
  const e = await fullGame(); e.players.get('u3').hearts = 2; e.players.get('u1').ap += 5; e.state.round += 1; // changes no event describes
  const r = build(e);
  assert.equal(r.ok, false);
  assert.ok(r.mismatches.some((m) => /T3\.hearts: live 2 ≠ replay 0/.test(m)), r.mismatches.join('\n'));
  assert.ok(r.mismatches.some((m) => /T1\.ap/.test(m)) && r.mismatches.some((m) => /state\.round/.test(m)));
  assert.equal(r.replay.final.verification.ok, false);
});

test('a tampered start section is caught', async () => {
  const e = await fullGame(), r = build(e), bad = JSON.parse(JSON.stringify(r.replay));
  bad.start.players[0].hearts = 1;
  assert.notDeepEqual(diffStates(rebuildFinal(bad), { players: [...e.players.values()], state: e.state }), []);
});

test('gaps are marked, never filled: a missing non-mutating event is flagged, a missing mutating one fails', async () => {
  const e = await fullGame(), run = e.events.find((x) => x.type === 'sched.run' && !x.changes);
  const a = build(e, { events: e.events.filter((x) => x.seq !== run.seq) });
  assert.equal(a.ok, true); assert.deepEqual(a.replay.header.events.gaps, [[run.seq, run.seq]]);
  assert.ok(a.warnings.some((w) => new RegExp(`Missing events #${run.seq}`).test(w)));
  const gone = e.events.find((x) => x.type === 'eliminate' && x.uid === 'u6'); // the only event that records u6's elimination
  const b = build(e, { events: e.events.filter((x) => x.seq !== gone.seq) });
  assert.equal(b.ok, false); assert.deepEqual(b.replay.header.events.gaps, [[gone.seq, gone.seq]]); assert.ok(b.mismatches.some((m) => /T6/.test(m)));
});

test('older logs: no schedule in game.start and a tally without a jury.round record are marked, not guessed', async () => {
  const e = await fullGame(), copy = JSON.parse(JSON.stringify(e.events));
  const gs = copy.find((x) => x.type === 'game.start'); delete gs.schedule; delete gs.tz;
  const jr = copy.findIndex((x) => x.type === 'jury.round'); copy.splice(jr, 1);
  const r = build(e, { events: copy });
  assert.equal(r.replay.schedule.initial.source, 'assumed-default'); assert.ok(r.warnings.some((w) => /assumed/.test(w)));
  assert.equal(r.replay.header.timeZone, TZ, 'falls back to the engine time zone');
  const j = r.replay.jury[0]; assert.equal(j.complete, false); assert.match(j.note, /not known/); assert.equal(j.jurors, undefined); assert.deepEqual(j.bonus, { u1: 1 });
});

test('schedule timeline: the shift and the changed schedule as they applied', async () => {
  const e = await fullGame(), { schedule } = build(e).replay, [pause, resume, change] = schedule.timeline;
  assert.equal(pause.status, 'active');
  assert.equal(resume.mode, 'shift'); assert.equal(resume.pausedMinutes, 30); assert.equal(resume.shiftMs, 1800000); assert.equal(resume.totalShiftMs, 1800000);
  assert.deepEqual(resume.effective, { windowStart: '18:30', windowEnd: '20:30', mapRelease: '20:30' });
  assert.equal(change.schedule.remindClose, 5); assert.equal(change.schedule.windowStart, '18:00', 'the permanent schedule is not touched by the shift');
  assert.equal(change.clearedShiftMs, undefined); assert.equal(change.shiftMs, 1800000, 'the current cycle is still shifted when the schedule is edited');
  assert.deepEqual(change.effective, { windowStart: '18:30', windowEnd: '20:30', mapRelease: '20:30' });
  assert.deepEqual(effectiveTimes({ windowStart: '18:00', windowEnd: '20:00', mapRelease: '20:00' }, 9 * 3600e3), { windowStart: '03:00', windowEnd: '05:00', mapRelease: '05:00' });
});

test('skip-mode pauses show their dropped events in the history', async () => {
  const e = await active(3); at('2026-12-09T17:00:00'); await e.tick(); await e.pause(); at('2026-12-09T18:30:00'); await e.resume({ mode: 'skip' });
  const r = build(e); assert.equal(r.ok, true, r.mismatches.join('; '));
  assert.equal(r.replay.schedule.timeline.at(-1).mode, 'skip'); assert.deepEqual(r.replay.schedule.timeline.at(-1).skipped, ['remind_jury', 'remind_open', 'tally', 'daily']);
  assert.equal(r.replay.events.filter((x) => x.type === 'sched.run' && x.reason === 'pause').length, 4);
  assert.equal(r.replay.events.filter((x) => x.type === 'jury.round' && x.skipped).length, 1, 'the discarded round is in the record, marked skipped');
  assert.deepEqual(r.replay.schedule.timeline.at(-1).performed, []);
});

test('an on-demand export in the middle of a game is marked in progress and still verifies', async () => {
  const e = await active(4); setAp(e, 'u1', 5);
  const r = build(e); assert.equal(r.ok, true, r.mismatches.join('; '));
  assert.equal(r.replay.header.status, 'in-progress'); assert.equal(r.replay.header.complete, false); assert.equal(r.replay.header.resultType, null); assert.equal(r.replay.final.complete, false);
  assert.deepEqual(r.replay.final.scores, []); assert.ok(r.replay.final.standings.every((s) => s.alive && s.placement == null));
});

test('a game the Host ended: result type host, no scores', async () => {
  const e = await active(3); await e.endGame();
  const r = build(e); assert.equal(r.ok, true); assert.equal(r.replay.header.resultType, 'host'); assert.deepEqual(r.replay.final.scores, []);
});

test('collective loss and World Peace both export and verify', async () => {
  const c = await active(3);
  for (const day of ['08', '09', '10']) { at(`2026-12-${day}T20:00:05`); await c.tick(); at(`2026-12-${String(Number(day) + 1).padStart(2, '0')}T18:00:05`); await c.tick(); if (c.state.status === 'ended') break; }
  if (c.state.status !== 'ended') for (let d = 11; d < 20 && c.state.status !== 'ended'; d++) { at(`2026-12-${d}T20:00:05`); await c.tick(); }
  assert.equal(c.state.status, 'ended'); const rc = build(c); assert.equal(rc.ok, true, rc.mismatches.join('; ')); assert.equal(rc.replay.header.resultType, 'collective');

  const p = await active(3); assert.ok((await p.declarePeace('u1')).ok);
  at('2026-12-12T00:00:00'); await p.tick(); assert.equal(p.state.status, 'ended');
  const rp = build(p); assert.equal(rp.ok, true, rp.mismatches.join('; ')); assert.equal(rp.replay.header.resultType, 'peace');
  assert.equal(rp.replay.final.scores.filter((s) => s.victory === 20).length, 3, 'three survivors split 60');
});

test('a game that never reached the map release exports from the events alone', async () => {
  const e = await lobby(3); const r = build(e);
  assert.equal(r.ok, true, r.mismatches.join('; ')); assert.equal(r.replay.start, null);
  assert.ok(r.warnings.some((w) => /never released/.test(w))); assert.equal(r.replay.header.status, 'in-progress');
});

test('no events: nothing to export; same input gives byte-identical output', async () => {
  const e = await lobby(0); e._resetEvents();
  assert.equal(build(e).ok, false);
  const g = await fullGame();
  assert.equal(stringifyReplay(build(g).replay), stringifyReplay(build(g).replay));
});

test('exportReplay runs under the engine lock and reflects the log', async () => {
  const e = await fullGame(); const r = await e.exportReplay({ now: new Date('2026-12-20T00:00:00Z') });
  assert.equal(r.ok, true); assert.equal(r.replay.header.events.lastSeq, e.evSeq);
  assert.deepEqual(fold(e.events).state.status, 'ended');
});

test('a cycle shift ends in the history, and a performed resume exports and verifies', async () => {
  const e = await active(3); at('2026-12-08T18:30:00'); await e.pause(); at('2026-12-08T21:00:00'); await e.resume({ mode: 'shift' });
  at('2026-12-08T22:30:05'); await e.tick();
  let r = build(e); assert.equal(r.ok, true, r.mismatches.join('; '));
  const tl = r.replay.schedule.timeline; assert.equal(tl.at(-1).kind, 'shift.end'); assert.equal(tl.at(-1).totalShiftMs, 0);
  assert.equal(tl.find((x) => x.kind === 'resume').totalShiftMs, 150 * 60000);

  const g = await active(3); at('2026-12-09T17:00:00'); await g.tick(); await g.pause(); at('2026-12-09T18:30:00');
  await g.resume({ mode: 'skip', perform: ['daily:2026-12-09'] });
  r = build(g); assert.equal(r.ok, true, r.mismatches.join('; '));
  const res = r.replay.schedule.timeline.at(-1); assert.deepEqual(res.performed, ['daily:2026-12-09']); assert.deepEqual(res.closed, []);
});
