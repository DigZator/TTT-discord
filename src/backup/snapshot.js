// Backup snapshots: everything needed to restore the current game, as one JSON document.
import { fold, findGaps } from '../replay/reducer.js';
import { TANK_FIELDS } from '../engine/events.js';
import { COLS, GRID } from '../engine/constants.js';

export const BACKUP_FORMAT = 'ttt-backup', BACKUP_VERSION = 1;

const strip = ({ pageId, ...p }) => p; // Notion page ids belong to the old database, not to the game

/** Snapshot from the running engine (memory is always newer than Notion, which is written behind). */
export function fromEngine(engine, { reason = 'manual', scores = [], now = new Date() } = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now.toISOString(), reason,
    lastSeq: engine.evSeq, day: engine.day(),
    state: JSON.parse(JSON.stringify(engine.state)),
    players: [...engine.players.values()].map((p) => JSON.parse(JSON.stringify(strip(p)))),
    votes: JSON.parse(JSON.stringify(engine.votes)),
    infra: JSON.parse(JSON.stringify(engine.infra ?? {})),
    scores, events: engine.events,
  };
}

/** Snapshot straight from the Notion data (used by the backup.js command line tool when the bot is not running). */
export async function fromStore(store, { reason = 'manual', now = new Date() } = {}) {
  const { players, votes, state, infra } = await store.load();
  const events = (await store.loadEvents?.()) ?? [];
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now.toISOString(), reason,
    lastSeq: events.at(-1)?.seq ?? 0, day: state?.round ?? 0,
    state: state ?? {}, players: players.map(strip), votes, infra: infra ?? {},
    scores: (await store.exportScores?.()) ?? [], events,
  };
}

/** Applies events newer than the snapshot (e.g. from an intact Events database) on top of it. */
export function applyTail(snap, tail) {
  const events = tail.filter((e) => e.seq > snap.lastSeq).sort((a, b) => a.seq - b.seq);
  if (!events.length) return { snap, applied: 0 };
  const merged = { ...snap, players: snap.players.map((p) => ({ ...p })), state: { ...snap.state }, events: [...snap.events, ...events] };
  const s = fold([], 0);
  for (const p of merged.players) { s.players.set(p.id, p); }
  Object.assign(s.state, {}); // state keys are merged below, never replaced wholesale
  for (const ev of events) {
    for (const c of ev.changes ?? []) {
      if (c.removed) { s.players.delete(c.uid); continue; }
      const p = s.players.get(c.uid) ?? { id: c.uid }; Object.assign(p, c.set); s.players.set(c.uid, p);
    }
    Object.assign(merged.state, ev.state ?? {});
    const p = s.players.get(ev.uid);
    if (ev.type === 'player.join' && p) { p.username = ev.username ?? null; p.tankName = null; }
    if (ev.type === 'name.change' && p) p.tankName = ev.tankName ?? null;
  }
  merged.players = [...s.players.values()];
  merged.lastSeq = events.at(-1).seq;
  const lastGame = new Date(new Date(events.at(-1).ts).getTime() - (merged.state.shiftMs ?? 0)).toISOString(); // the cursor is in game-clock time
  merged.state.cursor = [merged.state.cursor, lastGame].filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1); // never re-run what the log already shows as done
  return { snap: merged, applied: events.length };
}

/** Consistency checks. Returns { ok, errors, warnings, stats }. */
export function verifySnapshot(snap) {
  const errors = [], warnings = [];
  const err = (m) => errors.push(m), warn = (m) => warnings.push(m);
  if (snap?.format !== BACKUP_FORMAT) { err('Not a TTT backup file.'); return { ok: false, errors, warnings, stats: {} }; }
  if (snap.version !== BACKUP_VERSION) warn(`Backup version ${snap.version} (this tool expects ${BACKUP_VERSION}).`);
  const players = snap.players ?? [], st = snap.state ?? {}, grid = st.grid ?? GRID, events = snap.events ?? [];
  const ids = new Set();
  for (const p of players) { if (ids.has(p.id)) err(`Duplicate player ${p.id}.`); ids.add(p.id); }
  const tiles = new Map();
  for (const p of players) {
    if (p.alive) {
      if (p.x != null) {
        if (p.x < 0 || p.y < 0 || p.x >= grid || p.y >= grid) err(`${p.name}: position ${COLS[p.x]}${p.y + 1} is outside the ${grid}×${grid} grid.`);
        const k = `${p.x},${p.y}`; if (tiles.has(k)) err(`${p.name} and ${tiles.get(k)} share a tile.`); tiles.set(k, p.name);
      } else if (!['lobby', 'scheduled'].includes(st.status)) err(`${p.name}: living tank without a position.`);
      if (p.hearts < 1 || p.hearts > 4) err(`${p.name}: hearts ${p.hearts} out of range.`);
      if (p.ap < 0) err(`${p.name}: negative AP.`);
    } else if (p.placement == null) err(`${p.name}: eliminated without a placement.`);
  }
  for (const [rnd, byRound] of Object.entries(snap.votes ?? {}))
    for (const [voter, target] of Object.entries(byRound)) if (!ids.has(voter) || !ids.has(target)) err(`Round ${rnd}: vote ${voter} → ${target} refers to an unknown player.`);
  const { gaps, unknown } = findGaps(events);
  for (const g of gaps) err(`Event log gap: #${g[0]}–#${g[1]}${g[2] ? ` (${g[2]})` : ''}.`);
  if (unknown.length) warn(`${unknown.length} event(s) with an unknown schema version.`);
  if (events.length && events.at(-1).seq !== snap.lastSeq) err(`lastSeq is ${snap.lastSeq} but the log ends at #${events.at(-1).seq}.`);
  if (!events.length && players.length) warn('No event history in this backup (replay and reconciliation unavailable).');
  if (events.length && !gaps.length) { // reconcile the snapshot against the log
    const s = fold(events); let bad = 0;
    for (const p of players) {
      const r = s.players.get(p.id);
      if (!r) { if (bad++ < 10) err(`${p.name}: in the snapshot but never created by the event log.`); continue; }
      for (const f of TANK_FIELDS) if (JSON.stringify(p[f] ?? null) !== JSON.stringify(r[f] ?? null) && bad++ < 10) err(`${p.name}.${f}: snapshot ${JSON.stringify(p[f])} ≠ event log ${JSON.stringify(r[f])}.`);
    }
    for (const id of s.players.keys()) if (!ids.has(id) && bad++ < 10) err(`Event log has a player (${s.names.get(id) ?? id}) missing from the snapshot.`);
    if (bad > 10) err(`… and ${bad - 10} more mismatches.`);
    if (s.state.round !== (st.round ?? 0)) err(`Round: snapshot ${st.round} ≠ event log ${s.state.round}.`);
  }
  const alive = players.filter((p) => p.alive).length;
  return { ok: !errors.length, errors, warnings, stats: { players: players.length, alive, votes: Object.values(snap.votes ?? {}).reduce((n, r) => n + Object.keys(r).length, 0), events: events.length, lastSeq: snap.lastSeq, scores: (snap.scores ?? []).length, status: st.status, round: st.round, grid } };
}
