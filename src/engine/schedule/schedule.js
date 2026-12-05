// Daily schedule: clock helpers, window/reminder times, event list and the host-editable schedule.
import { DateTime } from 'luxon';
import { ok, fail } from '../util.js';
import { hm, validTime, fmt12 } from '../time.js';

export class ScheduleMethods {
  // ---------- helpers ----------
  // now() is the real clock. The schedule runs on the GAME clock: the real clock minus state.shiftMs, the total length of the
  // pauses the Host resumed with "shift". A pause of 2 h 30 min shifts every remaining scheduled event 2 h 30 min later; the
  // texts below show the shifted times, so players always see when things really happen. Stored instants that are real
  // (mapAt, activateAt, mapOpenedAt, peaceAt) move with the shift; the scheduler cursor lives in game-clock time.
  now() { return DateTime.now().setZone(this.tz); }

  shiftMs() { return this.state.shiftMs ?? 0; }

  gnow() { return this.now().minus(this.shiftMs()); }

  toReal(dt) { return dt.plus(this.shiftMs()); }

  // Minutes-of-day as players see them (shifted, wrapping past midnight).
  _clock(min) { return (((min + Math.round(this.shiftMs() / 60000)) % 1440) + 1440) % 1440; }

  // The schedule as it really happens now (the stored schedule plus the shift). A Host edit saves these times and clears the shift.
  effectiveSch() {
    const c = this.sch, t = (v) => { const m = this._clock(hm(v)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
    return { ...c, windowStart: t(c.windowStart), windowEnd: t(c.windowEnd), mapRelease: t(c.mapRelease) };
  }

  at(dt, h) { return dt.set({ hour: Math.floor(h / 60), minute: h % 60, second: 0, millisecond: 0 }); }

  // CF-07. Cut-off = OP_STR minus 12 h (06:00 by default). A start before the cut-off releases the map at once; from the cut-off
  // until MAP_REL it stays Scheduled until MAP_REL; at or after MAP_REL it releases at once. Times of day on a 24 h circle.
  mapCutoff() { return (((hm(this.sch.windowStart) - 720) % 1440) + 1440) % 1440; }

  mapTime() {
    const g = this.gnow(), m = g.hour * 60 + g.minute, rel = hm(this.sch.mapRelease), cut = this.mapCutoff();
    if (((m - cut + 1440) % 1440) >= ((rel - cut + 1440) % 1440)) return this.now(); // outside [cut-off, MAP_REL): release at once
    let t = this.at(g, rel); if (t <= g) t = t.plus({ days: 1 });
    return this.toReal(t);
  }

  // First window opening strictly after dt (a map opened at 8 PM Monday activates Tuesday 6 PM).
  firstWindowAfter(dt) { const g = dt.minus(this.shiftMs()), t = this.at(g, hm(this.sch.windowStart)); return this.toReal(g >= t ? t.plus({ days: 1 }) : t); } // real in, real out

  windowText() { const s = this.sch, a = fmt12(this._clock(hm(s.windowStart))), b = fmt12(this._clock(hm(s.windowEnd))); return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a} – ${b}`; }

  startText() { return fmt12(this._clock(hm(this.sch.windowStart))); }

  endText() { return fmt12(this._clock(hm(this.sch.windowEnd))); }

  mapText() { return fmt12(this._clock(hm(this.sch.mapRelease))); }

  // TM-18: a Discord timestamp shows every reader the time in their OWN time zone (the plain texts above are in the game's zone, for logs
  // and the Host). `min` is a stored minute-of-day; the result is today's occurrence, moved by any pause shift like the texts are.
  _stamp(min, style = 't') { const t = this.toReal(this.at(this.gnow().startOf('day'), ((min % 1440) + 1440) % 1440)); return `<t:${Math.floor(t.toSeconds())}:${style}>`; }

  startStamp() { return this._stamp(hm(this.sch.windowStart)); }

  endStamp() { return this._stamp(hm(this.sch.windowEnd)); }

  windowStamp() { return `${this.startStamp()}–${this.endStamp()}`; }

  tallyStamp() { return this._stamp(hm(this.sch.windowStart) - this.sch.tally); }

  mapStamp() { return this._stamp(hm(this.sch.mapRelease)); }

  tallyText() { return fmt12(this._clock(hm(this.sch.windowStart) - this.sch.tally)); }

  // Window boundary rule: opens at the start of the open minute, closes at the start of the close minute.
  inWindow() { const n = this.gnow(), m = n.hour * 60 + n.minute, c = this.sch; return !this._windowSkipped(n) && m >= hm(c.windowStart) && m < hm(c.windowEnd); }

  // True when the Host chose, at a resume, not to open that day's window (it never opens and brings no penalty). dt: a game-clock time; default is now.
  _windowSkipped(dt) { return !!this.state.skipDay && this.state.skipDay === (dt ?? this.gnow()).toISODate(); }

  nextEventTime() { // real time: map release (scheduled), first window (briefing) or the next daily event (active)
    const st = this.state, at = (iso) => DateTime.fromISO(iso).setZone(this.tz);
    if (st.status === 'scheduled' && st.mapAt) return at(st.mapAt);
    if (st.status === 'briefing' && st.activateAt) return at(st.activateAt);
    return st.status === 'active' ? this.toReal(this._nextEvent(this.gnow()).dt) : null;
  }

  _notActiveMsg() {
    const st = this.state, nt = this.nextEventTime(), rel = nt ? ` <t:${Math.floor(nt.toSeconds())}:R>` : '';
    if (st.status === 'scheduled') return `The game is scheduled: the map opens${rel}.`;
    if (st.status === 'briefing') return `The map is open, but actions unlock when the first operation window opens${rel}.`;
    if (st.status === 'ended') return 'The game has ended.';
    return 'No game is running.';
  }

  _events(c = this.sch) {
    const st = hm(c.windowStart), en = hm(c.windowEnd);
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

  // TM-17 (OD-13). A running game's schedule edit may not skip, repeat or shorten what is happening today. Events are tied to the game-clock
  // calendar day (the AP grant and the penalty are applied once per day), so for each of the tally, the window opening and the window closing:
  // one that already ran today cannot move into the future (it would repeat or reopen the window), and one that has not run yet cannot move
  // into the past (it would be skipped: a window with no AP grant, or an open window closed early). An open window is never shortened.
  // Reminders are exempt: a skipped or repeated reminder harms nobody. Returns the reasons the change is refused (empty = fine).
  _scheduleProblems(c) {
    const st = this.state, g = this.gnow(), nowS = g.hour * 3600 + g.minute * 60 + g.second, out = [];
    if (st.status === 'briefing' && st.mapOpenedAt) {
      const m = DateTime.fromISO(st.mapOpenedAt).setZone(this.tz).minus(this.shiftMs()), t = this.at(m, hm(c.windowStart));
      const first = this.toReal(m >= t ? t.plus({ days: 1 }) : t);
      if (first <= this.now()) out.push(`The first operation window (${c.windowStart}) would already be in the past.`);
      return out;
    }
    if (st.status !== 'active') return out;
    const pick = (cc) => Object.fromEntries(this._events(cc).map(([m, n]) => [n, m])), was = pick(this.sch), now = pick(c), past = (m) => m * 60 <= nowS;
    const why = {
      tally: ['The jury tally already ran today, so it cannot move to a later time today.', 'The jury tally would fall in the past and be skipped.'],
      daily: ['The window already opened today (its AP grant is done), so it cannot open again later today.', 'The window would open in the past without its daily AP grant.'],
      penalty: ['The window already closed today, so it cannot be reopened.', 'The window would end in the past: an open window is never shortened.'],
    };
    for (const k of ['tally', 'daily', 'penalty']) {
      if (past(was[k]) && !past(now[k])) out.push(why[k][0]);
      else if (!past(was[k]) && past(now[k])) out.push(why[k][1]);
    }
    if (this.inWindow() && !past(now.penalty) && now.penalty < was.penalty) out.push('An open window is never shortened: it ends later than the new closing time.');
    return out;
  }

  _scheduleDiff(c) {
    const lab = { windowStart: 'window opens', windowEnd: 'window closes', remindOpen: 'opening reminder (min before)', remindClose: 'closing reminder (min before)',
      remindJury: 'jury reminder (min before the tally)', tally: 'jury tally (min before the window)', mapRelease: 'map release' };
    return Object.keys(lab).filter((k) => c[k] !== this.sch[k]).map((k) => `${lab[k]}: ${this.sch[k]} → ${c[k]}`);
  }

  setSchedule(patch, { confirmed = false } = {}) {
    return this.lock.run(async () => {
      const c = { ...this.sch }; // the permanent schedule; a pause shift only moves the current cycle and is not saved into it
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
      // CF-07: the map may never be released less than 12 h before the first window (the first window is the next OP_STR after MAP_REL).
      const lead = ((st - hm(c.mapRelease)) % 1440 + 1440) % 1440 || 1440;
      if (lead < 720) return fail(`Map release ${c.mapRelease} would leave only ${Math.floor(lead / 60)} h ${lead % 60} min before the first window (${c.windowStart}). It needs at least 12 h.`);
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
      // TM-17: a running game (briefing or active) needs the fairness rule and a confirmation before the schedule changes.
      if (['briefing', 'active'].includes(this.state.status)) {
        const diff = this._scheduleDiff(c);
        if (!diff.length) return ok('🕒 The schedule is unchanged: nothing was saved and nothing was announced.');
        const problems = this._scheduleProblems(c);
        if (problems.length) return { ...fail(`This change would disturb today's game, so it was not saved:\n• ${problems.join('\n• ')}\nMake it after today's cycle is over (after midnight, game clock), or choose times that are still ahead.`), code: 'schedule-unfair' };
        if (!confirmed) return { ...fail(`This changes the schedule of a running game:\n• ${diff.join('\n• ')}\nEveryone is told in the announcement channel. Nothing that already happened today is repeated, and an open window is never shortened.`), code: 'confirm-schedule', diff };
      }
      this.state.schedule = c;
      const g = this.state;
      if (g.status === 'scheduled' && g.mapAt) g.mapAt = this.mapTime().toISO();
      if (g.status === 'briefing' && g.mapOpenedAt) g.activateAt = this.firstWindowAfter(DateTime.fromISO(g.mapOpenedAt).setZone(this.tz)).toISO();
      if (['briefing', 'active'].includes(g.status)) g.cursor = this.gnow().toISO(); // no replays of events the new times may have jumped over
      this._saveState(); this.hooks.touchAll?.(); this.hooks.scheduleChanged?.();
      this._log('schedule', JSON.stringify(c)); this._event('schedule.change', { schedule: c });
      if (g.status !== 'lobby') await this.announce(`🕒 **The daily schedule changed.** Operation window ${this.windowStamp()}; reminders ${c.remindOpen} min before it opens and ${c.remindClose} min before it closes${c.remindJury > 0 ? `; jury reminder ${c.remindJury} min before voting closes` : ''}.`, { channel: 'announcements' });
      return ok(`🕒 Schedule saved: window ${this.windowText()} · reminders ${c.remindOpen}/${c.remindClose} min · jury reminder ${c.remindJury > 0 ? `${c.remindJury} min before the tally` : 'off'} · jury tally ${c.tally} min before opening (${this.tallyText()}) · map release ${this.mapText()} (${this.tz}).${juryNote}`);
    });
  }
}
