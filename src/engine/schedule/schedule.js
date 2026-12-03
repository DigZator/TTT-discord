// Daily schedule: clock helpers, window/reminder times, event list and the host-editable schedule.
import { DateTime } from 'luxon';
import { ok, fail } from '../util.js';
import { hm, validTime, fmt12 } from '../time.js';

export class ScheduleMethods {
  // ---------- helpers ----------
  // The clock is always the real clock: after a pause the state is simply re-evaluated against the current time.
  now() { return DateTime.now().setZone(this.tz); }

  at(dt, h) { return dt.set({ hour: Math.floor(h / 60), minute: h % 60, second: 0, millisecond: 0 }); }

  // Today's map-release moment for 'n' (the start command opens the map at once if that moment has already passed).
  mapTime() { const n = this.now(), t = this.at(n, hm(this.sch.mapRelease)); return n >= t ? n : t; }

  // First window opening strictly after dt (a map opened at 8 PM Monday activates Tuesday 6 PM).
  firstWindowAfter(dt) { const t = this.at(dt, hm(this.sch.windowStart)); return dt >= t ? t.plus({ days: 1 }) : t; }

  windowText() { const s = this.sch, a = fmt12(s.windowStart), b = fmt12(s.windowEnd); return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a} – ${b}`; }

  startText() { return fmt12(this.sch.windowStart); }

  endText() { return fmt12(this.sch.windowEnd); }

  mapText() { return fmt12(this.sch.mapRelease); }

  tallyText() { return fmt12(hm(this.sch.windowStart) - this.sch.tally); }

  inWindow() { const n = this.now(), m = n.hour * 60 + n.minute, c = this.sch; return m >= hm(c.windowStart) && m < hm(c.windowEnd); }

  nextEventTime() { // real time: map release (scheduled), first window (briefing) or the next daily event (active)
    const st = this.state, at = (iso) => DateTime.fromISO(iso).setZone(this.tz);
    if (st.status === 'scheduled' && st.mapAt) return at(st.mapAt);
    if (st.status === 'briefing' && st.activateAt) return at(st.activateAt);
    return st.status === 'active' ? this._nextEvent(this.now()).dt : null;
  }

  _notActiveMsg() {
    const st = this.state, nt = this.nextEventTime(), rel = nt ? ` <t:${Math.floor(nt.toSeconds())}:R>` : '';
    if (st.status === 'scheduled') return `The game is scheduled: the map opens${rel}.`;
    if (st.status === 'briefing') return `The map is open, but actions unlock when the first operation window opens${rel}.`;
    if (st.status === 'ended') return 'The game has ended.';
    return 'No game is running.';
  }

  _events() {
    const c = this.sch, st = hm(c.windowStart), en = hm(c.windowEnd);
    const ev = [[st - c.remindOpen, 'remind_open'], [st - c.tally, 'tally'], [st, 'daily'], [en - c.remindClose, 'remind_close'], [en, 'penalty']];
    // Jury reminder: remindJury minutes before voting closes (= before the tally). 0 turns it off. A schedule saved before this option existed
    // could land on another event's minute (the scheduler would skip one of them), so a clashing reminder is simply left out.
    const jt = st - c.tally - (c.remindJury ?? 0);
    if ((c.remindJury ?? 0) > 0 && jt >= 0 && !ev.some(([m]) => m === jt)) ev.push([jt, 'remind_jury']);
    return ev.sort((x, y) => x[0] - y[0]);
  }

  _nextEvent(after) {
    const base = after.setZone(this.tz).startOf('day'), ev = this._events();
    for (let off = 0; off < 3; off++)
      for (const [min, name] of ev) {
        const dt = this.at(base.plus({ days: off }), min);
        if (dt > after) return { dt, name };
      }
  }

  setSchedule(patch) {
    return this.lock.run(async () => {
      const c = { ...this.sch };
      for (const k of ['windowStart', 'windowEnd', 'mapRelease']) if (patch[k] != null) {
        if (!validTime(patch[k])) return fail(`"${patch[k]}" is not a valid time. Use 24-hour HH:MM, e.g. 18:00.`);
        const [h, m] = String(patch[k]).trim().split(':').map(Number); c[k] = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      for (const k of ['remindOpen', 'remindClose', 'remindJury', 'tally']) if (patch[k] != null) {
        const v = Number(patch[k]);
        if (!Number.isInteger(v) || v < 0 || v > 600) return fail(`"${patch[k]}" is not a valid number of minutes (0–600).`);
        c[k] = v;
      }
      const st = hm(c.windowStart), en = hm(c.windowEnd);
      if (en <= st) return fail('The window must end after it starts, on the same day.');
      if (c.remindOpen > st || c.tally > st) return fail('A reminder or the tally would fall before midnight. Use fewer minutes.');
      if (c.remindClose >= en - st) return fail('The closing reminder must come after the window opens.');
      // Two events in the same minute would make the scheduler skip one of them (e.g. tally 0 hides the AP grant).
      const mins = [st - c.remindOpen, st - c.tally, st, en - c.remindClose, en];
      // The jury reminder (remindJury minutes before the tally) is checked last. If the host is editing that number, a problem is an error.
      // If it only clashes because another time moved, the reminder is skipped for now and the confirmation says so.
      let juryNote = '';
      if (c.remindJury > 0) {
        const jt = st - c.tally - c.remindJury, problem = jt < 0 ? 'would fall before midnight' : mins.includes(jt) ? 'would fall on the same minute as another event' : '';
        if (problem && patch.remindJury != null) return fail(`The jury reminder ${problem}. Pick a different number of minutes (it comes that many minutes before the tally).`);
        if (problem) juryNote = `\n⚠️ The jury reminder (${c.remindJury} min before the tally) ${problem}, so it is skipped until you change it.`;
        else mins.push(jt);
      }
      if (new Set(mins).size !== mins.length) return fail('Reminders (including the jury reminder) and the jury tally must each fall on a different minute from each other, the window opening and the window closing (use at least 1 minute).');
      this.state.schedule = c;
      const g = this.state, now = this.now();
      if (g.status === 'scheduled' && g.mapAt) g.mapAt = this.mapTime().toISO();
      if (g.status === 'briefing' && g.mapOpenedAt) g.activateAt = this.firstWindowAfter(DateTime.fromISO(g.mapOpenedAt).setZone(this.tz)).toISO();
      if (['briefing', 'active'].includes(g.status)) g.cursor = now.toISO(); // no replays of events the new times may have jumped over
      this._saveState(); this.hooks.touchAll?.(); this.hooks.scheduleChanged?.();
      this._log('schedule', JSON.stringify(c)); this._event('schedule.change', { schedule: c });
      if (g.status !== 'lobby') await this.announce(`🕒 **The daily schedule changed.** Operation window ${this.windowText()}; reminders ${c.remindOpen} min before it opens and ${c.remindClose} min before it closes${c.remindJury > 0 ? `; jury reminder ${c.remindJury} min before voting closes` : ''}.`, { channel: 'announcements' });
      return ok(`🕒 Schedule saved: window ${this.windowText()} · reminders ${c.remindOpen}/${c.remindClose} min · jury reminder ${c.remindJury > 0 ? `${c.remindJury} min before the tally` : 'off'} · jury tally ${c.tally} min before opening (${this.tallyText()}) · map release ${this.mapText()} (${this.tz}).${juryNote}`);
    });
  }
}
