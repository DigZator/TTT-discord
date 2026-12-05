// The 5-second scheduler tick and the daily events (reminders, jury tally, AP grant, inactivity penalty).
import { DateTime } from 'luxon';
import { JURY_VOTES_PER_AP, STALE_MIN, REMINDER_STALE_MIN } from '../constants.js';

export class SchedulerMethods {
  // ---------- scheduler ----------
  tick() { return this.lock.run(() => this._tick()); }

  async _tick() {
    const st = this.state;
    if (st.paused) return;
    let changed = false;
    if (st.status === 'scheduled') {
      if (st.mapAt && DateTime.fromISO(st.mapAt) <= this.now()) await this._openMap();
      return;
    }
    if (st.status === 'briefing' && DateTime.fromISO(st.activateAt) <= this.now()) { await this._activate(); changed = true; }
    while (st.status === 'briefing' || st.status === 'active') {
      const now = this.now();
      const { dt, name } = this._nextEvent(DateTime.fromISO(st.cursor).setZone(this.tz)); // game-clock time
      const real = this.toReal(dt), pe = this._peaceEnd();
      if (pe && pe <= now && pe <= real) { await this._endPeace(); changed = true; break; }
      if (real > now) break;
      st.cursor = dt.toISO(); changed = true;
      await this._runScheduled(name, now.diff(real, 'minutes').minutes, false, dt); // minutes late, not manual, the scheduled time (identifies the occurrence)
    }
    if (changed) this._saveState();
    this._flush('tick');
  }

  /**
   * Runs one scheduled operation and records the result (sched.run), success or failure. A failure is recorded and
   * the tick carries on, so one broken operation cannot block the others.
   */
  async _runScheduled(name, late, manual, dt, reason) {
    const base = { name, ...(dt ? { scheduled: dt.toISO() } : {}), lateMin: Math.round(late * 100) / 100, manual, ...(reason ? { reason } : {}) }, before = this.evSeq;
    try {
      await this[`_ev_${name}`](late, manual, dt);
      this._event('sched.run', { ...base, ok: true, skipped: this.evSeq === before && !['remind_open', 'remind_close'].includes(name) ? true : undefined });
    } catch (e) {
      console.error(`scheduled ${name} failed`, e);
      this._event('sched.run', { ...base, ok: false, error: String(e?.message ?? e).slice(0, 300) });
      this._event('bot.error', { where: `scheduled ${name}`, message: String(e?.message ?? e).slice(0, 300) });
      if (manual) throw e;
    }
    if (name === 'penalty' && !manual && this.shiftMs()) this._endShift(); // the shifted cycle is over: tomorrow is on the normal schedule
  }

  async _ev_remind_open(late) { // before the window opens (Briefing and Active)
    if (late > REMINDER_STALE_MIN) return;
    await this.announce(`⏳ **The operation window opens in ${this.sch.remindOpen} minutes** (${this.startStamp()}).`, { pingTank: true });
  }

  async _ev_remind_close(late) { // before the window closes
    if (this.state.status !== 'active' || late > REMINDER_STALE_MIN || this._windowSkipped()) return;
    await this.announce(`⏳ **The operation window closes in ${this.sch.remindClose} minutes** (${this.endStamp()}).`, { pingTank: true });
  }

  /** Before voting closes: reminds only the jurors who have not voted yet (in #jury). Silent if everyone has voted or voting is closed. */
  async _ev_remind_jury(late, manual = false, dt = null) {
    const st = this.state, key = dt && !manual ? `remind_jury:${dt.toISODate()}` : null;
    if (st.status !== 'active' || !st.voteOpen || late > REMINDER_STALE_MIN || !this._once(key, manual)) return;
    const voted = this.votes[st.round] ?? {}, waiting = [...this.players.values()].filter((p) => !p.alive && !voted[p.id]).map((p) => p.id);
    if (!waiting.length) return;
    this._event('jury.remind', { count: waiting.length }, { key });
    await this.announce(`⏳ **Voting closes in ${this.sch.remindJury} minutes** (${this.tallyStamp()}). Still to vote: ${waiting.map((id) => `<@${id}>`).join(' ')}\nCast your vote on your dashboard or with \`/vote\`.`, { channel: 'jury', mention: waiting });
  }

  /** The voting round's record when its tally was not counted (the Host skipped it after a pause): voting stops, the votes are discarded. */
  _skipTally(dt) {
    const st = this.state, key = `tally:${dt.toISODate()}`;
    if (st.status !== 'active' || !st.voteOpen || !this._once(key)) return false;
    const cast = this.votes[st.round] ?? {}, jurors = [...this.players.values()].filter((p) => !p.alive).map((p) => p.id);
    this._event('jury.round', { round: st.round, jurors, votes: Object.fromEntries(jurors.map((j) => [j, cast[j] ?? null])), counts: {}, bonus: {}, void: {}, skipped: true, reason: 'pause' });
    st.pendingBonus = {}; st.voteOpen = false;
    this._log('tally', 'skipped after a pause: voting stopped, votes discarded');
    this._event('jury.tally', { counts: {}, bonus: {}, skipped: true }, { key });
    return true;
  }

  async _ev_tally(_late, manual = false, dt = null) { // shortly before the window opens (no tally before the first window)
    const st = this.state, counts = {}, key = dt && !manual ? `tally:${dt.toISODate()}` : null;
    if (st.status !== 'active' || !this._once(key, manual) || (!manual && !st.voteOpen)) return; // voting already closed: this round was counted (or discarded) once
    for (const t of Object.values(this.votes[st.round] ?? {})) if (this.players.get(t)?.alive) counts[t] = (counts[t] ?? 0) + 1;
    // Every complete group of 3 votes is worth 1 AP; there is no cap.
    const bonus = {};
    for (const [t, n] of Object.entries(counts)) if (Math.floor(n / JURY_VOTES_PER_AP) > 0) bonus[t] = Math.floor(n / JURY_VOTES_PER_AP);
    // The full record of the round, for the audit log and replay: every eligible juror, how each voted (null = did not),
    // and the votes that did not count because the tank they named was no longer alive at the tally.
    const cast = this.votes[st.round] ?? {}, jurors = [...this.players.values()].filter((p) => !p.alive).map((p) => p.id);
    const voided = Object.fromEntries(Object.entries(cast).filter(([, t]) => !this.players.get(t)?.alive));
    this._event('jury.round', { round: st.round, jurors, votes: Object.fromEntries(jurors.map((j) => [j, cast[j] ?? null])), counts, bonus, void: voided });
    st.pendingBonus = bonus;
    st.voteOpen = false;
    this._log('tally', Object.entries(counts).map(([t, n]) => `${this.players.get(t)?.name}: ${n}`).join(', ') || 'no votes');
    this._event('jury.tally', { counts, bonus }, { key });
  }

  async _ev_daily(late, manual = false, dt = null) { // window opens (the first one is handled by _activate)
    const st = this.state, awarded = [], grants = {}, key = dt && !manual ? `daily:${dt.toISODate()}` : null;
    if (st.status !== 'active' || !this._once(key, manual)) return;
    for (const p of this.living()) {
      const bonus = st.pendingBonus?.[p.id] ?? 0;
      p.ap += 1 + bonus; p.active = false;
      grants[p.id] = [1, bonus];
      if (bonus) awarded.push(`${p.name} +${bonus}`);
      this._save(p);
    }
    st.pendingBonus = {}; st.round += 1; st.voteOpen = true;
    this._log('daily', `round ${st.round}` + (awarded.length ? ` | jury bonus: ${awarded.join(', ')}` : ''));
    this._event('ap.daily', { grants }, { key });
    this.hooks.touchAll?.();
    await this.announce(this.inWindow()
      ? (late > 2 ? `🔔 **The operation window is open until ${this.endStamp()}.** Every living tank received 1 AP.` : `🔔 **${this.startStamp()} — the operation window is open until ${this.endStamp()}.** Every living tank received 1 AP.`)
      : `🔔 **Every living tank received 1 AP.** The operation window is closed; the next one opens ${this.startStamp()}.`, { channel: 'announcements' });
    // No names, no counts. Several tanks may have crossed the mark, so the line never says how many. Silent if nobody earned it.
    if (awarded.length) await this.announce(`⚖️ **The jury has spoken.** At least one tank earned bonus AP (1 AP for every ${JURY_VOTES_PER_AP} votes). Others may have too: the jury doesn't say who or how much.`);
  }

  async _ev_penalty(late, manual = false, dt = null) { // window closes
    const key = dt && !manual ? `penalty:${dt.toISODate()}` : null;
    if (this.state.status !== 'active' || !this._once(key, manual)) return;
    if (!manual && this._windowSkipped(dt)) { this._event('penalty', { skipped: true, lazy: [], dead: [] }, { key }); return; } // the window never opened that day: nobody could act, so nobody is penalised
    const stale = late > STALE_MIN;
    if (stale) { this._event('penalty', { skipped: true, lazy: [], dead: [] }, { key }); await this.announce(`⏭️ Inactivity penalty skipped (the bot was offline at ${this.endStamp()}).`); return; }
    const alive = this.living(), lazy = alive.filter((p) => !p.active);
    await this.announce(`⏰ **${this.endStamp()} — the operation window is closed.**` + (lazy.length ? ' The inactivity penalty has been applied.' : ''), { channel: 'announcements' });
    if (!lazy.length) { this._event('penalty', { lazy: [], dead: [] }, { key }); return; }
    const dead = [];
    for (const p of lazy) { p.hearts -= 1; if (p.hearts <= 0) dead.push(p); }
    const after = alive.length - dead.length;
    this._event('penalty', { lazy: lazy.map((p) => p.id), dead: dead.map((p) => p.id) }, { key });
    for (const p of dead) this._eliminate(p, after, 'penalty');
    this._save(...lazy);
    this._log('penalty', `${lazy.length} penalized, ${dead.length} eliminated`);
    this.hooks.touchAll?.();
    for (const p of dead) await this.announce(this.showKiller ? `💀 **${p.name} was eliminated by inactivity.**` : `💀 **${p.name} was eliminated.**`);
    if (after === 0) await this._finish('collective');
    else if (after === 1) await this._finish('solo');
  }
}
