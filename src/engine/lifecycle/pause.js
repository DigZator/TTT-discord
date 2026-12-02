// Pause / resume. The clock never stops; resume re-evaluates the state against the real time.
import { DateTime } from 'luxon';
import { ok, fail } from '../util.js';

export class PauseMethods {
  // ---------- host / admin operations ----------
  pause() {
    return this.lock.run(async () => {
      const st = this.state;
      if (!['scheduled', 'briefing', 'active'].includes(st.status)) return fail('There is no running or scheduled game to pause.');
      if (st.paused) return fail('The game is already paused.');
      st.paused = true; st.pausedAt = this.now().toISO(); this._saveState();
      this._log('pause', 'game paused'); this.hooks.touchAll?.();
      await this.announce('⏸️ **The game has been paused by the host.**', { channel: 'announcements' });
      return ok('⏸️ Paused. Scheduled events and player actions are suspended.');
    });
  }

  // The clock never stops. On resume the state is re-evaluated against the real time:
  //  - AP grants and jury tallies that fell inside the pause are applied (catch-up);
  //  - reminders and the inactivity penalty that fell inside the pause are skipped (nobody could act);
  //  - a map release or first window that fell inside the pause happens right away (the tick does it);
  //  - the operation window is open or closed according to the clock, so a pause across the window means no actions.
  resume() {
    return this.lock.run(async () => {
      const st = this.state;
      if (!st.paused) return fail('The game is not paused.');
      const now = this.now(), from = DateTime.fromISO(st.pausedAt).setZone(this.tz), gap = now.diff(from);
      st.paused = false; st.pausedAt = null;
      if (st.peaceActive) st.peaceAt = DateTime.fromISO(st.peaceAt).plus(gap).toISO(); // the World Peace timer does not run while paused
      const caught = [], skipped = [];
      if (st.status === 'active') {
        st.cursor = from.toISO();
        for (let guard = 0; guard < 200; guard++) {
          const { dt, name } = this._nextEvent(DateTime.fromISO(st.cursor).setZone(this.tz));
          if (dt > now) break;
          st.cursor = dt.toISO();
          if (name === 'tally' || name === 'daily') { await this[`_ev_${name}`](0); caught.push(name); }
          else if (name === 'penalty') skipped.push('inactivity penalty');
        }
      }
      st.cursor = now.toISO(); this._saveState();
      const mins = Math.round(gap.as('minutes')), nxt = this.nextEventTime();
      this._log('resume', `paused ${mins} min; caught up: ${caught.join(', ') || 'nothing'}; skipped: ${skipped.join(', ') || 'nothing'}`); this.hooks.touchAll?.();
      const open = st.status === 'active' && this.inWindow();
      const where = open ? `The operation window is open until ${this.endText()}.`
        : st.status === 'active' ? `The operation window is closed${nxt ? `; the next event is <t:${Math.floor(nxt.toSeconds())}:R>` : ''}.`
        : nxt ? `Next event <t:${Math.floor(nxt.toSeconds())}:R>.` : '';
      await this.announce(`▶️ **The game has resumed.** ${where}` + (skipped.length ? ` The ${skipped.join(' and ')} that fell during the pause was skipped.` : ''), { channel: 'announcements' });
      return ok(`▶️ Resumed after ${mins} min. ${where}${skipped.length ? ` Skipped: ${skipped.join(', ')}.` : ''}${caught.length ? ` Caught up: ${caught.join(', ')}.` : ''}`);
    });
  }

  /** Edits the daily schedule. patch: any of windowStart/windowEnd/mapRelease ("HH:MM") and remindOpen/remindClose/tally (minutes). */
}
