// Replay JSON export (format "ttt-replay"). One self-contained file per game, built only from the structured event
// history. Nothing is inferred: where the history has a hole (an older log, a missing event) the file says so.
//
//   header    format version, game id, start and end, time zone, grid, settings, result, the rules constants
//   schedule  the daily schedule at the start and every change, pause and resume after it
//   start     the starting arrangement (right after the map release) and the game state at that moment
//   events    every event, verbatim, in seq order
//   jury      one entry per jury round: jurors, each juror's vote, counts, bonus AP, votes that did not count
//   final     result, standings, scores, a checksum of the final state, and the verification result
//
// Verification: the file is read back the way a simulator would read it (start + events, nothing else), the final state is
// rebuilt with the event reducer and compared field by field with the live final state. Any difference fails the export.
import crypto from 'node:crypto';
import { emptyReplay, applyEvent, findGaps } from './reducer.js';
import { TANK_FIELDS, STATE_FIELDS } from '../engine/events.js';
import { THRESH, JURY_VOTES_PER_AP, PEACE_HOURS, PEACE_VP, PEACE_MAX_TANKS, P0, MAX_HEARTS, START_HEARTS, START_AP, HEAL_COST, tile, rangeOf } from '../engine/constants.js';
import { colorForSlot } from '../engine/colors.js';
import { DEFAULT_SCHEDULE } from '../engine/time.js';
import { EVENT_VERSION } from '../engine/schema.js';

export const REPLAY_FORMAT = 'ttt-replay', REPLAY_VERSION = 1;

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const nil = (v) => (v === undefined ? null : v);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

/** Times as they really happen: the schedule's clock times moved later by the pause shift (wrapping past midnight). */
export function effectiveTimes(schedule, shiftMs = 0) {
  const sh = Math.round(shiftMs / 60000), at = (t) => hhmm((((mins(t) + sh) % 1440) + 1440) % 1440);
  return { windowStart: at(schedule.windowStart), windowEnd: at(schedule.windowEnd), mapRelease: at(schedule.mapRelease) };
}

const tankRec = (p) => Object.fromEntries([['id', p.id], ...TANK_FIELDS.map((f) => [f, nil(p[f])])]);

/** Checksum of the game state that matters: every tank's tracked fields plus the tracked game-state fields. */
export function stateChecksum(players, state) {
  const list = [...players].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(tankRec);
  const st = Object.fromEntries(STATE_FIELDS.map((f) => [f, nil(state[f])]));
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(canon({ players: list, state: st }))).digest('hex')}`;
}

/** Field-by-field differences between a rebuilt state ({players: Map, state}) and the live one. Empty = identical. */
export function diffStates(rebuilt, live) {
  const out = [], same = (a, b) => JSON.stringify(canon(nil(a))) === JSON.stringify(canon(nil(b)));
  const liveBy = new Map(live.players.map((p) => [p.id, p]));
  for (const [id, r] of rebuilt.players) {
    const p = liveBy.get(id), nm = p?.name ?? rebuilt.names.get(id) ?? id;
    if (!p) { out.push(`${nm}: in the replay but not in the live game`); continue; }
    for (const f of TANK_FIELDS) if (!same(p[f], r[f])) out.push(`${nm}.${f}: live ${JSON.stringify(nil(p[f]))} ≠ replay ${JSON.stringify(nil(r[f]))}`);
  }
  for (const p of live.players) if (!rebuilt.players.has(p.id)) out.push(`${p.name}: in the live game but never created by the replay`);
  for (const f of STATE_FIELDS) if (!same(live.state[f], rebuilt.state[f])) out.push(`state.${f}: live ${JSON.stringify(nil(live.state[f]))} ≠ replay ${JSON.stringify(nil(rebuilt.state[f]))}`);
  return out;
}

/**
 * Rebuilds the final state from the replay file alone: the starting arrangement plus the events after it (or all events
 * when the game never reached the map release). This is what a simulator or a reader of the file can do.
 */
export function rebuildFinal(replay) {
  const s = emptyReplay();
  let from = 0;
  if (replay.start) {
    for (const p of replay.start.players) { const rec = { id: p.id }; for (const f of TANK_FIELDS) rec[f] = nil(p[f]); s.players.set(p.id, rec); s.names.set(p.id, p.name); }
    Object.assign(s.state, clone(replay.start.state)); from = replay.start.seq;
  }
  for (const ev of replay.events) if (ev.seq > from) applyEvent(s, ev);
  return s;
}

/** Game id: derived from the start time, so it is the same every time the file is rebuilt. */
const gameIdOf = (startTs, firstTs) => `ttt-${new Date(startTs ?? firstTs ?? 0).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`;

/**
 * Builds and verifies the replay.
 * @param events  the game's event log (any order; it is sorted by seq)
 * @param players the live tank objects, and state the live game state: the final state the replay must reproduce
 * Returns { ok, replay, mismatches, warnings, filename }. When ok is false the replay must not be published.
 */
export function buildReplay({ events, players, state, tz = null, now = new Date() }) {
  const warnings = [], sorted = clone(events ?? []).sort((a, b) => a.seq - b.seq); // a JSON copy: exactly what a reader of the file sees
  if (!sorted.length) return { ok: false, replay: null, mismatches: ['There are no recorded events to export.'], warnings, filename: null };

  const integrity = findGaps(sorted);
  for (const g of integrity.gaps) warnings.push(`Missing events #${g[0]}–#${g[1]}${g[2] ? ` (${g[2]})` : ''}: what happened there is not in the file.`);
  if (integrity.unknown.length) warnings.push(`${integrity.unknown.length} event(s) have an unknown schema version.`);

  // ---- one pass over the history ----
  const s = emptyReplay(), casts = {}, jury = [], timeline = [];
  let startEv = null, endEv = null, mapEv = null, start = null, settings = null, schedule = null, curSch = null, shiftMs = 0, pendingRound = null;
  for (const ev of sorted) {
    applyEvent(s, ev);
    if (ev.state?.shiftMs !== undefined) shiftMs = ev.state.shiftMs;
    switch (ev.type) {
      case 'game.start': startEv ??= ev; schedule ??= ev.schedule ? { source: 'game.start', ...clone(ev.schedule) } : null; if (ev.schedule) curSch ??= ev.schedule; break;
      case 'settings.change': settings = clone(ev.settings); break;
      case 'game.map':
        if (!mapEv) {
          mapEv = ev;
          start = {
            seq: ev.seq, ts: ev.ts,
            players: [...s.players.values()].map((p) => ({ ...tankRec(p), tile: p.x == null ? null : tile(p.x, p.y), range: rangeOf(p), slot: nil(p.slot), colour: p.slot ? colorForSlot(p.slot) : null })).sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || (a.id < b.id ? -1 : 1)),
            state: Object.fromEntries(STATE_FIELDS.map((f) => [f, clone(s.state[f])])),
          };
        }
        break;
      case 'schedule.change': curSch = ev.schedule; timeline.push({ kind: 'schedule.change', seq: ev.seq, ts: ev.ts, schedule: clone(ev.schedule), shiftMs, ...(ev.clearedShiftMs ? { clearedShiftMs: ev.clearedShiftMs } : {}), effective: effectiveTimes(ev.schedule, shiftMs) }); break;
      case 'game.pause': timeline.push({ kind: 'pause', seq: ev.seq, ts: ev.ts, status: ev.status ?? null }); break;
      case 'game.resume': timeline.push({ kind: 'resume', seq: ev.seq, ts: ev.ts, mode: ev.mode ?? 'legacy', pausedMinutes: ev.minutes, shiftMs: ev.shiftMs ?? 0, totalShiftMs: shiftMs, skipped: ev.skipped ?? [], ...(ev.performed ? { performed: ev.performed } : {}), ...(ev.closed ? { closed: ev.closed } : {}), effective: effectiveTimes(curSch ?? DEFAULT_SCHEDULE, shiftMs) }); break;
      case 'sched.run': if (ev.name === 'shift_end') timeline.push({ kind: 'shift.end', seq: ev.seq, ts: ev.ts, totalShiftMs: shiftMs }); break;
      case 'vote.cast': ((casts[ev.round] ??= {})[ev.uid] = { seq: ev.seq, ts: ev.ts, target: ev.target }); break;
      case 'jury.round': pendingRound = { ev, names: new Map(s.names) }; jury.push({ __ev: ev, __names: pendingRound.names }); break;
      case 'jury.tally':
        if (!(pendingRound && pendingRound.ev.round === ev.round && jury.at(-1)?.__ev === pendingRound.ev))
          jury.push({ legacy: ev });
        pendingRound = null; break;
      case 'game.end': endEv ??= ev; break;
      default: break;
    }
  }

  // ---- schedule ----
  const initial = schedule ?? { source: 'assumed-default', ...DEFAULT_SCHEDULE };
  if (!schedule) warnings.push('The game.start event has no schedule (log written before schema version 2 recorded it): the default schedule is assumed for the opening times.');

  // ---- jury ----
  const dailyAfter = (seq) => sorted.find((e) => e.type === 'ap.daily' && e.seq > seq);
  const nm = (names, id) => names.get(id) ?? s.names.get(id) ?? id;
  const juryOut = jury.map((j) => {
    if (j.legacy) {
      const t = j.legacy;
      return { round: t.round, tallySeq: t.seq, tallyAt: t.ts, complete: false, counts: clone(t.counts), bonus: clone(t.bonus), note: 'No jury.round record exists for this tally (log written before schema version 2): the juror list and each juror\'s vote are not known.' };
    }
    const ev = j.__ev, names = j.__names, cast = casts[ev.round] ?? {}, applied = dailyAfter(ev.seq);
    const voidMap = ev.void ?? {};
    return {
      round: ev.round, tallySeq: ev.seq, tallyAt: ev.ts, complete: true,
      jurors: ev.jurors.map((id) => ({ id, name: nm(names, id) })),
      votes: ev.jurors.map((id) => {
        const target = ev.votes[id] ?? null, c = cast[id];
        return { juror: id, jurorName: nm(names, id), voted: target != null, target, targetName: target ? nm(names, target) : null, ...(c && c.target === target ? { castSeq: c.seq, castAt: c.ts } : {}), counted: target != null && !(id in voidMap) };
      }),
      counts: Object.entries(ev.counts).map(([target, votes]) => ({ target, targetName: nm(names, target), votes, bonusAP: ev.bonus[target] ?? 0 })),
      voidedVotes: Object.entries(voidMap).map(([juror, target]) => ({ juror, jurorName: nm(names, juror), target, targetName: nm(names, target), reason: 'target-not-alive-at-tally' })),
      bonusEarned: clone(ev.bonus),
      bonusApplied: applied ? { seq: applied.seq, ts: applied.ts, byTank: Object.fromEntries(Object.entries(applied.grants ?? {}).filter(([, g]) => g[1] > 0).map(([id, g]) => [id, g[1]])) } : null,
    };
  });

  // ---- final ----
  const rules = {
    jury: { votesPerBonusAP: JURY_VOTES_PER_AP, bonusCap: null, votesForTanksNoLongerAlive: 'void: not counted, listed in voidedVotes' },
    startingHearts: START_HEARTS, startingAP: START_AP, maxHearts: MAX_HEARTS, healCostAP: HEAL_COST,
    rangeThresholdsCumulativeAP: THRESH, baseRange: 2,
    worldPeace: { holdHours: PEACE_HOURS, maxTanksToDeclare: PEACE_MAX_TANKS, survivorsSplitPoints: PEACE_VP },
    placementPointsSolo: P0, eventSchemaVersion: EVENT_VERSION,
  };
  const names = s.names;
  const standings = [...s.players.values()].map((p) => ({ placement: nil(p.placement), id: p.id, name: names.get(p.id) ?? p.name ?? p.id, alive: !!p.alive, hearts: nil(p.hearts), ap: nil(p.ap), invested: nil(p.invested), range: rangeOf({ invested: p.invested ?? 0 }), tile: p.alive && p.x != null ? tile(p.x, p.y) : null, eliminationOrder: nil(p.seq) }))
    .sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1));
  const scores = (endEv?.scores ?? []).map((r) => ({ id: r.uid, name: names.get(r.uid) ?? r.uid, victory: r.victory, placement: r.placement, total: r.victory + r.placement }));

  const grid = startEv?.grid ?? mapEv?.grid ?? s.state.grid ?? null;
  const replay = {
    header: {
      format: REPLAY_FORMAT, version: REPLAY_VERSION, gameId: gameIdOf(startEv?.ts, sorted[0].ts), generatedAt: now.toISOString(),
      status: endEv ? 'ended' : 'in-progress', complete: !!endEv, resultType: endEv?.kind ?? null,
      startedAt: startEv?.ts ?? null, endedAt: endEv?.ts ?? null, timeZone: startEv?.tz ?? tz ?? null,
      grid, playerCount: startEv?.players ?? s.players.size,
      settings: { minPlayers: startEv?.minPlayers ?? null, expectedPlayers: startEv?.expectedPlayers ?? null, gridSizeOverride: settings?.gridSize ?? null },
      events: { count: sorted.length, firstSeq: sorted[0].seq, lastSeq: sorted.at(-1).seq, gaps: integrity.gaps, unknownVersions: integrity.unknown },
      rules, warnings,
    },
    schedule: { initial, timeline, initialEffective: effectiveTimes(initial, 0) },
    start,
    events: sorted,
    jury: juryOut,
    final: null,
  };
  if (start?.players.some((p) => !p.slot)) warnings.push('Some tanks have no room slot in the log (joined before slots were recorded): their colour is unknown.');
  if (!start) warnings.push(mapEv ? 'No starting arrangement could be built.' : 'The map was never released, so there is no starting arrangement; the final state is rebuilt from the events alone.');

  // ---- verification: read the file back the way a simulator would, and compare with the live game ----
  const rebuilt = rebuildFinal(replay), folded = (() => { const f = emptyReplay(); for (const ev of sorted) applyEvent(f, ev); return f; })();
  const live = { players: [...players], state };
  const mismatches = diffStates(rebuilt, live);
  const rebuiltSum = stateChecksum(rebuilt.players.values(), rebuilt.state), foldedSum = stateChecksum(folded.players.values(), folded.state), liveSum = stateChecksum(live.players, live.state);
  if (rebuiltSum !== foldedSum) mismatches.push('The start section and the event history disagree: rebuilding from start + events gives a different state than replaying every event from the beginning.');
  replay.final = {
    complete: !!endEv, resultType: endEv?.kind ?? null, round: s.state.round, standings, scores,
    checksum: rebuiltSum, checksumOf: 'every tank\'s tracked fields (id, name, x, y, hearts, ap, invested, alive, active, placement, seq) and the tracked game-state fields, as sorted-key JSON, SHA-256',
    verification: { ok: !mismatches.length, method: 'rebuilt from start + events with the event reducer, compared with the live final state', liveChecksum: liveSum, rebuiltChecksum: rebuiltSum, mismatches },
  };
  return { ok: !mismatches.length, replay, mismatches, warnings, filename: `replay-${replay.header.gameId}.json` };
}

/** One section per block, one event per line: readable in an editor, friendly to grep and to diff. */
export function stringifyReplay(replay) {
  const parts = Object.entries(replay).map(([k, v]) => (k === 'events' ? ` "events": [\n${v.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n ]` : ` ${JSON.stringify(k)}: ${JSON.stringify(v, null, 1).replace(/\n/g, '\n ')}`));
  return `{\n${parts.join(',\n')}\n}\n`;
}
