// Map release: opens the alliance forum and refreshes the dashboards (the threads themselves are created at /join).
import { ChannelType, ThreadAutoArchiveDuration } from 'discord.js';

export class ReleaseMethods {
  /** True once the map has been released (Briefing, Active, Ended): the map and identity exist from then until reset. */
  get released() { return ['briefing', 'active', 'ended'].includes(this.engine.state.status); }

  async ensureDashThread(n) {
    const rec = this.room(n); if (!rec?.channel || !rec.uid) return null;
    const ch = await this.guild.channels.fetch(rec.channel).catch(() => null); if (!ch) return null;
    let th = rec.thread ? await this.guild.channels.fetch(rec.thread).catch(() => null) : null;
    if (!th) {
      th = await ch.threads.create({ name: '🎛️ dashboard', type: ChannelType.PublicThread, autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek });
      rec.thread = th.id; rec.dash = null; this.saveInfra();
    }
    await th.members.add(rec.uid).catch(() => {});
    return th;
  }

  /** Engine hook, fired when the map is released (Scheduled -> Briefing): open the alliance forum, refresh the dashboards. */
  async releaseMap() {
    try {
      const wasOpen = this.infra.allianceOpen;
      await this.setAllianceOpen(true);
      if (!wasOpen) await this.post('alliance', '🗺️ **The alliance forum is now open.** Create a private thread, invite the tanks you want to talk to, and make your plans before the first operation window.');
      for (const rec of this.infra.rooms) if (rec?.uid) { await this.ensureDashThread(rec.n); this.touch(rec.uid, true); }
      if (!this.infra.identityMap) { this.infra.identityMap = true; this.infra.identity = null; this.saveInfra(); await this.postIdentity('map'); }
      this.boardForce = true; this.markJury();
    } catch (e) { this.error(e, 'map release'); }
  }
}
