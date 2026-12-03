// Eliminations, World Peace expiry, game end and scoring.
import { DateTime } from 'luxon';
import { PEACE_HOURS } from '../constants.js';
import { computeScores, describeScores } from './points.js';

export class ScoringMethods {
  _peaceEnd() {
    const s = this.state;
    return s.peaceActive ? DateTime.fromISO(s.peaceAt).setZone(this.tz).plus({ hours: PEACE_HOURS }) : null;
  }

  peaceEndReal() { return this._peaceEnd(); }

  _eliminate(p, aliveAfter, cause = 'host', by = null) {
    Object.assign(p, { alive: false, ap: 0, invested: 0, x: null, y: null, hearts: 0,
      placement: aliveAfter + 1, seq: ++this.state.elimSeq });
    this._save(p);
    this._event('eliminate', { uid: p.id, cause, by, placement: p.placement });
    this.hooks.jury?.();
  }

  async _endPeace() {
    this.state.peaceActive = false;
    await this._finish('peace');
  }

  // ---------- ending & scoring ----------
  async _finish(kind) {
    const st = this.state, living = this.living();
    if (kind === 'solo') living[0].placement = 1;
    if (kind === 'peace') living.forEach((p) => { p.placement = 1; });
    const scores = computeScores(kind, this.players.values());
    st.status = 'ended'; st.peaceActive = false; st.endedAt = new Date().toISOString();
    this._save(...this.players.values()); this._saveState();
    this.store.addScores(scores.map((r) => [r.id, r.name, r.victory, r.placement])); this._log('end', kind);
    this._event('game.end', { kind, scores: scores.map((r) => ({ uid: r.id, victory: r.victory, placement: r.placement })) });
    const head = { solo: `🏆 **${living[0]?.name} wins — last tank standing!**`,
      peace: `☮️ **World Peace holds!** Survivors: ${living.map((p) => p.name).join(', ')}`,
      collective: '💥 **Collective loss** — the inactivity penalty eliminated every remaining tank.' }[kind];
    await this.announce(head);
    await this.announce(`${head}\n\n**Points this game**\n${describeScores(kind, scores)}`, { channel: 'announcements' });
  }

  async _checkSolo() { if (this.state.status === 'active' && this.living().length === 1) await this._finish('solo'); }
}
