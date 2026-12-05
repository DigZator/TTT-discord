// Structured, ordered event log (the audit trail that backup, recovery, private history and replay are built on).
//
// Schema: schema/event.v2.json (validated at write time; human reference in schema/EVENTS.md).
// Every event: { v, seq, ts, [recv_ts, cmd, actor], type, day, round, ...data, changes?, state?, key? }
//   seq      gapless counter, starts at 1 for every game. THE order key: replay and reconstruction sort by seq only.
//   ts       strictly increasing (max(now, previous + 1 ms)); display and audit only
//   cmd      shared by every event one user command produced; recv_ts = when that command arrived (before it waited for the lock)
//   changes  exactly what the event changed on tanks: [{ uid, set: { field: newValue } }, { uid, set, added: true }, { uid, removed: true }]
//   state    changed game-state fields (status, round, grid, pending bonus ...) as new values
//   key      idempotency key of scheduled effects (e.g. "daily:3"); an effect whose key is already logged is never applied twice
// Changes are computed by diffing the live objects against the last logged values, so a mutation can never be missed
// by forgetting to describe it. Replay and recovery apply the deltas; they never re-run the rules.
import { DateTime } from 'luxon';
import { EVENT_VERSION, validateEvent } from './schema.js';
export { EVENT_VERSION };
// Command events that carry the command's input and outcome.
const COMMAND_TYPES = (t) => t.startsWith('action.') || t === 'vote.cast' || t === 'peace.declare';
export const TANK_FIELDS = ['name', 'x', 'y', 'hearts', 'ap', 'invested', 'alive', 'active', 'placement', 'seq'];
export const STATE_FIELDS = ['status', 'round', 'voteOpen', 'paused', 'peaceActive', 'peaceUsed', 'peaceAt', 'peaceBy', 'grid', 'pendingBonus', 'elimSeq', 'endedAt', 'shiftMs', 'skipDay'];

const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const pick = (o, fields) => Object.fromEntries(fields.map((f) => [f, clone(o[f])]));

export class EventMethods {
  _initEvents(events) {
    this.events = [...events].sort((a, b) => a.seq - b.seq);
    this.evSeq = this.events.length ? this.events[this.events.length - 1].seq : 0;
    this.keys = new Set(this.events.map((e) => e.key).filter(Boolean));
    this._lastTs = this.events.length ? DateTime.fromISO(this.events[this.events.length - 1].ts) : null;
    this._cmd = null;
    this.strictEvents ??= process.env.TTT_STRICT_EVENTS === '1'; // tests throw on an invalid event; production logs a warning
    this._rebase();
  }

  /**
   * After a crash the event log (local file, written synchronously) can be ahead of Notion (written behind).
   * If the log is complete, its values win for the fields it tracks. Returns what was corrected.
   */
  _reconcileWithLog(fold, findGaps) {
    if (!this.events.length || findGaps(this.events).gaps.length) return [];
    const s = fold(this.events), fixed = [];
    for (const [id, r] of s.players) {
      let p = this.players.get(id);
      if (!p) { p = { id, name: r.name, tankName: null, username: r.username ?? null, artMsgId: null, ...r }; this.players.set(id, p); this.store.savePlayer?.(p); fixed.push(`${r.name}: recreated`); continue; }
      for (const f of TANK_FIELDS) if (!same(p[f], r[f] ?? null) && r[f] !== undefined) { fixed.push(`${p.name}.${f}: ${JSON.stringify(p[f])} → ${JSON.stringify(r[f])}`); p[f] = r[f]; }
      this.store.savePlayer?.(p);
    }
    for (const f of STATE_FIELDS) if (s.state[f] !== undefined && !same(this.state[f], s.state[f])) { fixed.push(`state.${f}: ${JSON.stringify(this.state[f])} → ${JSON.stringify(s.state[f])}`); this.state[f] = s.state[f]; }
    const last = this.events.at(-1);
    const lastGame = last?.ts ? DateTime.fromISO(last.ts).setZone(this.tz).minus(this.state.shiftMs ?? 0) : null; // the cursor is in game-clock time
    if (fixed.length && lastGame && (!this.state.cursor || DateTime.fromISO(this.state.cursor) < lastGame)) this.state.cursor = lastGame.toISO(); // never re-run what the log shows as done
    if (fixed.length) { this._saveState(); this._rebase(); }
    return fixed;
  }

  /** Remembers the current values as the baseline for the next diff. */
  _rebase() {
    this._known = new Map([...this.players.values()].map((p) => [p.id, pick(p, TANK_FIELDS)]));
    this._knownState = pick(this.state, STATE_FIELDS);
  }

  _diff() {
    const changes = [], known = new Map(), state = {};
    for (const p of this.players.values()) {
      const cur = pick(p, TANK_FIELDS), old = this._known.get(p.id);
      known.set(p.id, cur);
      if (!old) changes.push({ uid: p.id, set: cur, added: true });
      else {
        const set = {}; for (const f of TANK_FIELDS) if (!same(old[f], cur[f])) set[f] = cur[f];
        if (Object.keys(set).length) changes.push({ uid: p.id, set });
      }
    }
    for (const id of this._known.keys()) if (!known.has(id)) changes.push({ uid: id, removed: true });
    const curState = pick(this.state, STATE_FIELDS);
    for (const f of STATE_FIELDS) if (!same(this._knownState[f], curState[f])) state[f] = curState[f];
    return { changes, state, known, curState };
  }

  /** Next event timestamp: never equal to or earlier than the previous one, so every event has its own time. */
  _nextTs() {
    let t = this.now();
    if (this._lastTs && t <= this._lastTs) t = this._lastTs.plus({ milliseconds: 1 });
    this._lastTs = t;
    return t;
  }

  /** Runs one user command: its events share a command id and the time it arrived. Call inside the engine lock, after the tick. */
  async _command(actor, input, recv, fn) {
    this._cmd = { cmd: `c${this.evSeq + 1}`, recv_ts: recv.toISO(), actor, input };
    try { return await fn(); } finally { this._cmd = null; }
  }

  /** Records an event. `key` marks a scheduled effect as applied. */
  _event(type, data = {}, { key } = {}) {
    const { changes, state, known, curState } = this._diff();
    this._known = known; this._knownState = curState;
    const c = this._cmd;
    const ev = { v: EVENT_VERSION, seq: ++this.evSeq, ts: this._nextTs().toISO(), ...(c ? { recv_ts: c.recv_ts, cmd: c.cmd, actor: c.actor } : {}), type, day: this.day(), round: this.state.round, ...data };
    if (c && COMMAND_TYPES(type)) { ev.input = c.input; ev.outcome = type === 'action.fail' ? 'fail' : 'ok'; }
    if (key) { ev.key = key; this.keys.add(key); }
    if (changes.length) ev.changes = changes;
    if (Object.keys(state).length) ev.state = state;
    const bad = validateEvent(ev);
    if (bad.length) {
      if (this.strictEvents) throw new Error(`Invalid ${type} event: ${bad.join('; ')}`);
      console.warn(`Event ${ev.seq} (${type}) does not match the schema: ${bad.join('; ')}`);
    }
    this.events.push(ev);
    try { this.store.appendEvent?.(ev); } catch (e) { console.error('event write failed', e); }
    try { this.hooks.event?.(ev); } catch (e) { console.error('event hook failed', e); }
    return ev;
  }

  /** For the Discord layer: records an event that is not a game rule (role.change, art.*, bot.error, archive.step ...). Never throws. */
  record(type, data = {}) {
    try { return this._event(type, data); } catch (e) { console.error(`could not record ${type}:`, e.message); return null; }
  }

  /** Logs anything that changed since the last event and was not described by one (should be rare). */
  _flush(reason = '') {
    const d = this._diff();
    if (d.changes.length || Object.keys(d.state).length) this._event('sys.delta', { reason });
  }

  /** False when this scheduled effect was already applied (manual host triggers always run). */
  _once(key, manual = false) { return manual || !key || !this.keys.has(key); }

  /** Starts a fresh log (new game). */
  _resetEvents() { this.events = []; this.evSeq = 0; this.keys = new Set(); this._lastTs = null; this._rebase(); }

  /** Events concerning one tank (as actor or as affected party), newest last. For the host's history view. */
  eventsFor(uid) {
    return this.events.filter((e) => e.uid === uid || e.target === uid || e.by === uid || e.changes?.some((c) => c.uid === uid) || e.grants?.[uid] || e.bonus?.[uid] || e.lazy?.includes(uid));
  }
}
