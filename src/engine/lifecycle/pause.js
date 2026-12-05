// Pause / resume. While the game is paused nothing scheduled fires: no reminder, tally, AP grant, window open or close,
// penalty, map release or first window. The Host chooses what happens when the game resumes:
//
//   shift (default)  The part of the pause that fell on the CURRENT daily cycle is added to state.shiftMs, so that cycle's
//                    remaining events (and the window) move later and the players get the time back. The shift is temporary:
//                    it ends when that cycle's window closes (the penalty event), so tomorrow runs on the normal schedule.
//                    The "part that fell on the cycle" is measured from the later of (the moment of the pause, the moment the
//                    cycle's window opens): a pause that ends before the window would have opened shifts nothing.
//                    The one-off instants (map release, first window) move by the same overlap; the World Peace timer is
//                    frozen for the whole pause.
//   skip             The original clock is kept and nothing is shifted. The Host is ASKED about the events that fell inside
//                    the pause (resumePlan): opening the window (which also grants the AP) and the jury tally can each be
//                    performed now or skipped. Reminders are dropped. The closing events run at once: voting stops, and
//                    the window closes with its inactivity penalty (but only for a window that really was open that day).
//                    A skipped window never opens: the day is marked in state.skipDay and the next one is normal.
import { DateTime } from 'luxon';
import { ok, fail } from '../util.js';
import { hm } from '../time.js';

export const RESUME_MODES = ['shift', 'skip'];
const LABEL = { remind_open: 'opening reminder', remind_close: 'closing reminder', remind_jury: 'jury reminder', tally: 'jury tally', daily: 'AP grant and window opening', activate: 'first window', penalty: 'inactivity penalty' };
const span = (ms) => { const m = Math.round(ms / 60000), h = Math.floor(m / 60); return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };

export class PauseMethods {
  // ---------- host / admin operations ----------
  pause() {
    return this.lock.run(async () => {
      const st = this.state;
      if (!['scheduled', 'briefing', 'active'].includes(st.status)) return fail('There is no running or scheduled game to pause.');
      if (st.paused) return fail('The game is already paused.');
      await this._tick(); // whatever was already due runs before the freeze, so the pause never swallows it
      if (!['scheduled', 'briefing', 'active'].includes(st.status)) return fail('The game ended just now; there is nothing to pause.');
      st.paused = true; st.pausedAt = this.now().toISO(); this._saveState();
      this._log('pause', 'game paused'); this._event('game.pause', { status: st.status }); this.hooks.touchAll?.();
      await this.announce('⏸️ **The game has been paused by the host.**', { channel: 'announcements' });
      return ok('⏸️ Paused. Scheduled events and player actions are suspended. When you resume, choose to shift the schedule or skip what was missed.');
    });
  }

  /** What resume would do right now, for the Host's confirmation message. */
  pauseInfo() {
    const st = this.state;
    if (!st.paused) return null;
    const gap = this.now().diff(DateTime.fromISO(st.pausedAt)).toMillis();
    return { ms: Math.max(0, gap), text: span(Math.max(0, gap)) };
  }

  // ---------- shift ----------
  /** The real instant the shift pivots on: the moment of the next window opening (map release when scheduled, first window when in the briefing). */
  _pivot() {
    const st = this.state, at = (iso) => DateTime.fromISO(iso).setZone(this.tz);
    if (st.status === 'scheduled') return st.mapAt ? at(st.mapAt) : null;
    if (st.status === 'briefing') return st.activateAt ? at(st.activateAt) : null;
    if (st.status !== 'active' || !st.cursor) return null;
    const { dt } = this._nextEvent(DateTime.fromISO(st.cursor).setZone(this.tz)); // the cycle the next pending event belongs to
    return this.toReal(this.at(dt, hm(this.sch.windowStart)));
  }

  /** How much of the pause landed on the cycle that is being shifted. */
  _overlap(now) {
    const from = DateTime.fromISO(this.state.pausedAt), pivot = this._pivot(), start = pivot && pivot > from ? pivot : from;
    return Math.max(0, now.diff(start).toMillis());
  }

  /** The shifted cycle is over (its window just closed): back to the normal schedule. Anything the shift swallowed (only with a shift of about a day) is dropped and recorded. */
  _endShift() {
    const st = this.state, was = this.shiftMs();
    if (!was) return;
    st.shiftMs = 0;
    this._dropDue('shift');
    this._event('sched.run', { name: 'shift_end', ok: true, manual: false, reason: 'shift', lateMin: 0, skipped: undefined });
    this._saveState();
  }

  /** Records and skips every recurring event whose time has already passed (cursor moves on). Returns their names. */
  _dropDue(reason) {
    const st = this.state, now = this.now(), names = [];
    for (let guard = 0; guard < 500; guard++) {
      const { dt, name } = this._nextEvent(DateTime.fromISO(st.cursor).setZone(this.tz));
      if (this.toReal(dt) > now) break;
      st.cursor = dt.toISO(); names.push(name);
      this._event('sched.run', { name, scheduled: dt.toISO(), ok: true, skipped: true, manual: false, reason });
    }
    return names;
  }

  // ---------- skip: what fell inside the pause ----------
  /** Recurring events (and the first window) that fell inside the pause, oldest first. Nothing is changed. */
  _missed(now) {
    const st = this.state, out = [];
    if (!['briefing', 'active'].includes(st.status) || !st.cursor) return out;
    let act = null, cur = DateTime.fromISO(st.cursor).setZone(this.tz);
    if (st.status === 'briefing' && st.activateAt && DateTime.fromISO(st.activateAt) <= now) {
      act = DateTime.fromISO(st.activateAt).minus(this.shiftMs()).setZone(this.tz);
      out.push({ name: 'activate', dt: act, date: act.toISODate() });
    }
    for (let guard = 0; guard < 500; guard++) {
      const { dt, name } = this._nextEvent(cur);
      if (this.toReal(dt) > now) break;
      cur = dt;
      if (act && dt <= act) out.push({ name, dt, date: dt.toISODate(), pre: true }); // before the first window: nothing to ask, recorded as dropped
      else out.push({ name, dt, date: dt.toISODate() });
    }
    return out.sort((a, b) => a.dt.toMillis() - b.dt.toMillis() || (a.name === 'activate' ? -1 : 0));
  }

  _closeReal(m) { return this.toReal(this.at(m.dt, hm(this.sch.windowEnd))); }

  /** The questions resume asks in skip mode: which of the missed events to perform now. Empty when there is nothing to decide. */
  resumePlan() {
    const st = this.state;
    if (!st.paused) return null;
    const now = this.now(), items = [], closing = [];
    for (const m of this._missed(now)) {
      if (m.pre) continue;
      const open = this._closeReal(m) > now, id = `${m.name}:${m.date}`, day = m.dt.toFormat('ccc d LLL');
      if (m.name === 'activate' && open) items.push({ id, name: m.name, date: m.date, label: `${day}: open the first operation window now`, detail: `Dashboards go live either way. Perform: the window opens now and runs until ${this.endText()}. Skip: it stays closed until the next day.` });
      else if (m.name === 'daily' && st.status === 'active') items.push({ id, name: m.name, date: m.date, label: open ? `${day}: open the operation window and grant AP` : `${day}: grant the daily AP`,
        detail: open ? `Perform: 1 AP (plus any jury bonus) to every living tank and the window opens now, until ${this.endText()}. Skip: no AP, no window today; the next day is normal.`
          : 'The window\'s closing time has already passed, so it stays closed. Perform: every living tank still receives the daily AP (plus any jury bonus). Skip: no AP today.' });
      else if (m.name === 'tally' && st.status === 'active') items.push({ id, name: m.name, date: m.date, label: `${day}: count the jury votes`, detail: 'Perform: the votes are counted and the bonus AP is paid when the window opens. Skip: voting still stops, but that round\'s votes are discarded.' });
      else if (m.name === 'penalty') closing.push(`${day}: window close and inactivity penalty (only if that day's window was open)`);
    }
    return { ms: this.pauseInfo().ms, text: this.pauseInfo().text, items, closing };
  }

  resume({ mode = 'shift', perform = [] } = {}) {
    return this.lock.run(async () => {
      const st = this.state;
      if (!RESUME_MODES.includes(mode)) return fail(`Unknown resume mode "${mode}". Use shift or skip.`);
      if (!st.paused) return fail('The game is not paused.');
      const now = this.now(), gapMs = Math.max(0, now.diff(DateTime.fromISO(st.pausedAt)).toMillis());
      let chosen = new Set();
      if (mode === 'skip') {
        const valid = new Set(this.resumePlan().items.map((i) => i.id)), bad = [...perform].filter((id) => !valid.has(id));
        if (bad.length) return fail(`Not something that can be performed now: ${bad.join(', ')}.`);
        chosen = new Set(perform);
      }
      const overlap = mode === 'shift' ? this._overlap(now) : 0;
      st.paused = false; st.pausedAt = null;
      if (st.peaceActive) st.peaceAt = DateTime.fromISO(st.peaceAt).plus(gapMs).toISO(); // the World Peace timer does not run while paused

      const skipped = [], performed = [], closed = [];
      if (mode === 'shift') {
        if (st.status === 'scheduled' && st.mapAt) st.mapAt = DateTime.fromISO(st.mapAt).plus(overlap).toISO();
        else if (st.status === 'briefing' && st.activateAt) { st.activateAt = DateTime.fromISO(st.activateAt).plus(overlap).toISO(); st.shiftMs = this.shiftMs() + overlap; }
        else if (st.status === 'active') st.shiftMs = this.shiftMs() + overlap;
      } else await this._resumeSkip(now, chosen, { skipped, performed, closed });
      this._saveState();

      const mins = Math.round(gapMs / 60000), nxt = this.nextEventTime();
      this._event('game.resume', { minutes: mins, mode, shiftMs: overlap, skipped, ...(mode === 'skip' ? { performed, closed } : {}) });
      this._log('resume', `paused ${mins} min; ${mode}${mode === 'shift' ? ` (${Math.round(overlap / 60000)} min on the current cycle)` : `; performed: ${performed.join(', ') || 'nothing'}; closed: ${closed.join(', ') || 'nothing'}; skipped: ${skipped.join(', ') || 'nothing'}`}`); this.hooks.touchAll?.();
      if (st.status === 'ended') return ok(`▶️ Resumed after ${span(gapMs)}; the game ended while closing the missed events.`);

      const open = st.status === 'active' && this.inWindow();
      const where = open ? `The operation window is open until ${this.endStamp()}.`
        : st.status === 'active' ? `The operation window is closed${nxt ? `; the next event is <t:${Math.floor(nxt.toSeconds())}:R>` : ''}.`
        : nxt ? `Next event <t:${Math.floor(nxt.toSeconds())}:R>.` : '';
      let what;
      if (mode === 'shift') what = overlap ? `Today's remaining events moved ${span(overlap)} later (the window is now ${this.windowStamp()}); tomorrow is on the normal schedule.` : 'Nothing was missed, so nothing moved.';
      else {
        const lab = (ids) => [...new Set(ids.map((n) => LABEL[n.split(':')[0]] ?? n))].join(', ');
        what = [performed.length ? `Performed now: ${lab(performed)}.` : '', closed.length ? `Closed immediately: ${lab(closed)}.` : '', skipped.length ? `Skipped: ${lab(skipped)}.` : ''].filter(Boolean).join(' ') || 'Nothing was missed.';
      }
      await this.announce(`▶️ **The game has resumed.** ${what} ${where}`, { channel: 'announcements' });
      return ok(`▶️ Resumed after ${span(gapMs)} (${mode}). ${what} ${where}`);
    });
  }

  /** Skip mode: runs the missed events in order. Chosen ones are performed, the rest dropped; closing events run at once. */
  async _resumeSkip(now, chosen, { skipped, performed, closed }) {
    const st = this.state;
    const drop = (m, reason = 'pause') => { skipped.push(m.name); this._event('sched.run', { name: m.name, scheduled: m.dt.toISO(), ok: true, skipped: true, manual: false, reason }); };
    for (const m of this._missed(now)) {
      if (st.status === 'ended') break;
      const id = `${m.name}:${m.date}`, late = now.diff(this.toReal(m.dt), 'minutes').minutes, open = this._closeReal(m) > now;
      if (this.toReal(m.dt) > now) continue;
      if (DateTime.fromISO(st.cursor) < m.dt) st.cursor = m.dt.toISO();
      if (m.pre) { drop(m); continue; }
      if (m.name === 'activate') {
        const go = chosen.has(id) && open;
        if (!go) st.skipDay = m.date; // the window stays closed that day (dashboards go live anyway)
        await this._activate({ windowOpen: go });
        if (go) performed.push(id);
        else { skipped.push('activate'); this._event('sched.run', { name: 'activate', scheduled: m.dt.toISO(), ok: true, skipped: true, manual: false, reason: 'pause' }); }
      } else if (m.name === 'tally') {
        if (chosen.has(id)) { await this._runScheduled('tally', Math.max(0, late), false, m.dt, 'resume'); performed.push(id); }
        else { this._skipTally(m.dt); drop(m); }
      } else if (m.name === 'daily') {
        if (chosen.has(id)) {
          if (!open) st.skipDay = m.date; // grant the AP, but the window itself is already over
          await this._runScheduled('daily', Math.max(0, late), false, m.dt, 'resume'); performed.push(id);
        } else { st.skipDay = m.date; drop(m); }
      } else if (m.name === 'penalty') {
        if (st.status === 'active' && st.skipDay !== m.date) { await this._runScheduled('penalty', 0, false, m.dt, 'resume'); closed.push('penalty'); }
        else drop(m);
      } else drop(m);
    }
  }
}
