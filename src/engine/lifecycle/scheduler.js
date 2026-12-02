// The 5-second scheduler tick and the daily events (reminders, jury tally, AP grant, inactivity penalty).
import { DateTime } from 'luxon';
import { JURY_VOTES_FOR_BONUS, STALE_MIN, REMINDER_STALE_MIN } from '../constants.js';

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
      const { dt, name } = this._nextEvent(DateTime.fromISO(st.cursor).setZone(this.tz));
      const pe = this._peaceEnd();
      if (pe && pe <= now && pe <= dt) { await this._endPeace(); changed = true; break; }
      if (dt > now) break;
      st.cursor = dt.toISO(); changed = true;
      await this[`_ev_${name}`](now.diff(dt, 'minutes').minutes); // argument = how many minutes late the event runs
    }
    if (changed) this._saveState();
  }

  async _ev_remind_open(late) { // before the window opens (Briefing and Active)
    if (late > REMINDER_STALE_MIN) return;
    await this.announce(`⏳ **The operation window opens in ${this.sch.remindOpen} minutes** (${this.startText()}).`);
  }

  async _ev_remind_close(late) { // before the window closes
    if (this.state.status !== 'active' || late > REMINDER_STALE_MIN) return;
    await this.announce(`⏳ **The operation window closes in ${this.sch.remindClose} minutes** (${this.endText()}).`);
  }

  async _ev_tally() { // shortly before the window opens (no tally before the first window)
    const st = this.state, counts = {};
    if (st.status !== 'active') return;
    for (const t of Object.values(this.votes[st.round] ?? {})) if (this.players.get(t)?.alive) counts[t] = (counts[t] ?? 0) + 1;
    st.pendingBonus = Object.keys(counts).filter((t) => counts[t] >= JURY_VOTES_FOR_BONUS);
    st.voteOpen = false;
    this._log('tally', Object.entries(counts).map(([t, n]) => `${this.players.get(t)?.name}: ${n}`).join(', ') || 'no votes');
  }

  async _ev_daily() { // window opens (the first one is handled by _activate)
    const st = this.state, awarded = [];
    if (st.status !== 'active') return;
    for (const p of this.living()) {
      p.ap += 1; p.active = false;
      if (st.pendingBonus.includes(p.id)) { p.ap += 1; awarded.push(p.name); }
      this._save(p);
    }
    st.pendingBonus = []; st.round += 1; st.voteOpen = true;
    this._log('daily', `round ${st.round}` + (awarded.length ? ` | jury bonus: ${awarded.join(', ')}` : ''));
    this.hooks.touchAll?.();
    await this.announce(this.inWindow()
      ? `🔔 **${this.startText()} — the operation window is open until ${this.endText()}.** Every living tank received 1 AP.`
      : `🔔 **Every living tank received 1 AP.** The operation window is closed; the next one opens ${this.startText()}.`, { channel: 'announcements' });
    // No names, no counts. Several tanks may have crossed the mark, so the line never says how many. Silent if nobody earned it.
    if (awarded.length) await this.announce(`⚖️ **The jury has spoken.** At least one tank crossed the ${JURY_VOTES_FOR_BONUS}-vote mark and receives an extra AP. Others may have crossed it too: the jury doesn't say who.`);
  }

  async _ev_penalty(late) { // window closes
    if (this.state.status !== 'active') return;
    const stale = late > STALE_MIN;
    if (stale) { await this.announce(`⏭️ Inactivity penalty skipped (the bot was offline at ${this.endText()}).`); return; }
    const alive = this.living(), lazy = alive.filter((p) => !p.active);
    await this.announce(`⏰ **${this.endText()} — the operation window is closed.**` + (lazy.length ? ' The inactivity penalty has been applied.' : ''), { channel: 'announcements' });
    if (!lazy.length) return;
    const dead = [];
    for (const p of lazy) { p.hearts -= 1; if (p.hearts <= 0) dead.push(p); }
    const after = alive.length - dead.length;
    for (const p of dead) this._eliminate(p, after);
    this._save(...lazy);
    this._log('penalty', `${lazy.length} penalized, ${dead.length} eliminated`);
    this.hooks.touchAll?.();
    for (const p of dead) await this.announce(`💀 **${p.name} was eliminated by the inactivity penalty.**`);
    if (after === 0) await this._finish('collective');
    else if (after === 1) await this._finish('solo');
  }
}
