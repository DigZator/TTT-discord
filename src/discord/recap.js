// Posts the public recap to #announcements once, when a game has ended. Survives restarts (infra.recap is saved).
import { buildRecap, formatRecap } from '../engine/recap.js';
import { sleep } from './util.js';

export class RecapMethods {
  async recapWorker() {
    if (!this.ready || this.engine.state.status !== 'ended' || this.infra.recap) return;
    this.infra.recap = true; this.saveInfra(); // claimed first, so a slow post cannot be started twice
    try { for (const part of formatRecap(buildRecap(this.engine))) { await this.post('announcements', part); await sleep(400); } }
    catch (e) { this.infra.recap = false; this.saveInfra(); throw e; }
  }
}
