// Room names (username, then tankname-username); renames are queued and rate-limited.
import { pad } from '../util.js';

export class NamingMethods {
  // ---------- room names ----------
  roomName(rec) {
    const slug = (t) => String(t ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const p = rec.uid ? this.engine.players.get(rec.uid) : null;
    if (!p) return `player-${pad(rec.n)}`;
    return [p.tankName ? slug(p.tankName) : '', slug(p.username)].filter(Boolean).join('-') || `player-${pad(rec.n)}`; // username, or tankname-username
  }

  queueRename(n) { this.renameQ.add(n); }

  // Discord limits channel renames to 2 per 10 minutes, so renames are coalesced and rate-limited here.
  async renameWorker() {
    for (const n of [...this.renameQ]) {
      const rec = this.room(n); if (!rec?.channel) { this.renameQ.delete(n); continue; }
      const ch = await this.guild.channels.fetch(rec.channel).catch(() => null), want = this.roomName(rec);
      if (!ch || ch.name === want) { this.renameQ.delete(n); continue; }
      const log = (this.renameLog.get(n) ?? []).filter((t) => Date.now() - t < 10 * 60e3);
      this.renameLog.set(n, log);
      if (log.length >= 2) continue; // try again later
      await ch.setName(want).catch((e) => this.error(e, `rename room ${n}`));
      log.push(Date.now()); this.renameQ.delete(n);
    }
  }

  async reconcileRoomNames() { for (const r of this.infra.rooms) if (r?.channel) this.queueRename(r.n); }
}
