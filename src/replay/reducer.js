// Pure event reducer: rebuilds tank and game state by applying the deltas stored in the events.
// Used by replay, backup verification and restore. It never runs game rules, so it cannot "invent" anything.
import { READABLE_VERSIONS } from '../engine/schema.js';

export const emptyReplay = () => ({
  state: { status: 'lobby', round: 0, grid: null, voteOpen: false, paused: false, peaceActive: false, peaceUsed: false, peaceAt: null, peaceBy: null, pendingBonus: {}, elimSeq: 0, endedAt: null, shiftMs: 0, skipDay: null },
  players: new Map(), names: new Map(),
});

export function applyEvent(s, ev) {
  for (const c of ev.changes ?? []) {
    if (c.removed) { s.players.delete(c.uid); continue; }
    const p = s.players.get(c.uid) ?? { id: c.uid };
    Object.assign(p, c.set); s.players.set(c.uid, p);
    if (c.set?.name) s.names.set(c.uid, c.set.name);
  }
  Object.assign(s.state, ev.state ?? {});
  if (ev.type === 'player.join') { const p = s.players.get(ev.uid); if (p) { p.username = ev.username ?? null; p.tankName = null; p.slot = ev.slot ?? null; } }
  if (ev.type === 'player.replace') { const p = s.players.get(ev.to); if (p) p.username = ev.username ?? null; }
  if (ev.type === 'name.change') { const p = s.players.get(ev.uid); if (p) p.tankName = ev.tankName ?? null; }
  return s;
}

/** State after applying events[0 .. upto-1]. */
export function fold(events, upto = events.length) {
  const s = emptyReplay();
  for (let i = 0; i < upto && i < events.length; i++) applyEvent(s, events[i]);
  return s;
}

/** Missing sequence numbers and unknown schema versions: shown, never papered over. */
export function findGaps(events, { from = 1 } = {}) {
  const gaps = [], unknown = [];
  let expect = from;
  for (const ev of events) {
    if (ev.seq > expect) gaps.push([expect, ev.seq - 1]);
    else if (ev.seq < expect) gaps.push([ev.seq, ev.seq, 'out-of-order or duplicate']);
    expect = ev.seq + 1;
    if (!READABLE_VERSIONS.includes(ev.v)) unknown.push(ev.seq);
  }
  return { gaps, unknown };
}

/** Days with the index range of their events. Day 0 = lobby and briefing. */
export function dayIndex(events) {
  const days = [];
  events.forEach((ev, i) => {
    const d = ev.day ?? 0, last = days[days.length - 1];
    if (last && last.day === d) { last.end = i; last.count++; } else days.push({ day: d, start: i, end: i, count: 1 });
  });
  return days;
}
