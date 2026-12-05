// Private action history: each tank's own log, posted into its player room as things happen.
// Rules (see engine/describe.js): own actions and outcomes only; attacks stay anonymous unless they eliminate.
import { affected, playerLines } from '../../engine/describe.js';
import { NOPING } from '../util.js';

const BACKUP_ON = new Set(['game.start', 'game.map', 'game.activate', 'game.end', 'game.pause', 'game.resume', 'admin.set', 'admin.revive']);

export class HistoryMethods {
  /** Engine hook: called synchronously for every recorded event. */
  onEvent(ev) {
    const e = this.engine, ctx = { name: (id) => e.players.get(id)?.name ?? 'a tank', player: (id) => e.players.get(id) };
    for (const uid of affected(ev)) {
      if (!e.players.has(uid)) continue;
      const lines = playerLines(ev, uid, ctx);
      if (!lines.length) continue;
      const q = this.histQ.get(uid) ?? []; this.histQ.set(uid, q);
      for (const l of lines) q.push(`<t:${Math.floor(new Date(ev.ts).getTime() / 1000)}:T> ${l}`);
    }
    if (BACKUP_ON.has(ev.type)) this.backupSoon(ev.type);
    if (ev.type === 'game.end') setImmediate(() => this.host?.exportReplayFile('game end').catch((e) => this.error(e, 'replay export'))); // after the engine lock is released; the export takes it itself
  }

  /** Sends queued history lines to the player rooms (one message per tank per pass, newest last). */
  async historyWorker() {
    let sent = 0;
    for (const [uid, q] of this.histQ) {
      if (sent >= 3) break;
      const rec = this.roomOf(uid);
      if (!rec) { if (q.length > 60) q.splice(0, q.length - 60); continue; } // no room (yet): keep the latest lines
      const ch = await this.guild.channels.fetch(rec.channel).catch(() => null);
      if (!ch) continue;
      let buf = ''; const take = [];
      for (const l of q) { if (buf && (buf + '\n' + l).length > 1900) break; buf += (buf ? '\n' : '') + l.slice(0, 1900); take.push(l); }
      if (!buf) { this.histQ.delete(uid); continue; }
      q.splice(0, take.length); if (!q.length) this.histQ.delete(uid);
      await ch.send({ content: buf, allowedMentions: NOPING }); sent++;
    }
  }
}
