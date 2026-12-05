// Backups: JSON snapshots of the whole game posted to a thread in #masterlogger.
import { AttachmentBuilder, ChannelType, ThreadAutoArchiveDuration } from 'discord.js';
import zlib from 'node:zlib';
import { fromEngine } from '../backup/snapshot.js';
import { NOPING } from './util.js';

const HOUR = 3600e3, DAY = 24 * HOUR;

export class BackupMethods {
  /** Requests a backup shortly (changes within 30 s are covered by one). */
  backupSoon(reason) { this.backupWanted ??= { reason, at: Date.now() }; }

  async backupWorker() {
    if (!this.ready) return;
    const now = Date.now(), e = this.engine, every = Number(this.env.BACKUP_INTERVAL_HOURS || 24) * HOUR;
    if (this.backupWanted && now - this.backupWanted.at >= 30e3) { const r = this.backupWanted.reason; this.backupWanted = null; await this.runBackup(r); return; }
    if (e.state.status === 'lobby' && !e.players.size) return; // nothing worth saving
    if (now - this.lastBackupAt >= every) await this.runBackup(this.lastBackupAt ? 'scheduled' : 'startup');
  }

  async backupThread() {
    const ch = await this.chan('logger'); if (!ch) return null;
    let th = this.infra.backupThread ? await this.guild.channels.fetch(this.infra.backupThread).catch(() => null) : null;
    if (!th) {
      th = await ch.threads.create({ name: '💾 backups', type: ChannelType.PublicThread, autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek, reason: 'TTT backups' });
      this.infra.backupThread = th.id; this.saveInfra();
    }
    if (th.archived) await th.setArchived(false).catch(() => {});
    return th;
  }

  /** Posts a snapshot; returns { name, size, snap } or null. */
  async runBackup(reason = 'manual') {
    if (this._backing) return null;
    this._backing = true;
    try {
      const th = await this.backupThread(); if (!th) return null;
      let scores = []; try { scores = await this.store.exportScores(); } catch (e) { this.logTag('BACKUP', `victory board not included (${e.message})`); }
      const snap = fromEngine(this.engine, { reason, scores });
      let buf = Buffer.from(JSON.stringify(snap)), ext = 'json';
      if (buf.length > 7.5e6) { buf = zlib.gzipSync(buf); ext = 'json.gz'; } // Discord's attachment limit
      const name = `ttt-backup-${new Date().toISOString().replace(/[:.]/g, '-')}-seq${snap.lastSeq}.${ext}`;
      await th.send({ content: `💾 **Backup** · ${reason} · day ${snap.day} · event #${snap.lastSeq} · ${snap.players.length} tanks · ${Math.ceil(buf.length / 1024)} KB`, files: [new AttachmentBuilder(buf, { name })], allowedMentions: NOPING });
      this.lastBackupAt = Date.now();
      this.logTag('BACKUP', `${reason}: ${name} (${Math.ceil(buf.length / 1024)} KB)`);
      await this.pruneBackups(th).catch((e) => this.error(e, 'backup prune'));
      return { name, size: buf.length, snap };
    } catch (e) { this.error(e, 'backup'); return null; } finally { this._backing = false; }
  }

  /** Retention: everything from the last 48 h, then one per day for 30 days. */
  async pruneBackups(th) {
    const msgs = [...(await th.messages.fetch({ limit: 100 })).values()].filter((m) => m.author.id === this.client.user.id && m.attachments.size);
    msgs.sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    const now = Date.now(), seenDay = new Set(); let deleted = 0;
    for (const m of msgs) {
      const age = now - m.createdTimestamp; if (age < 2 * DAY) continue;
      const day = new Date(m.createdTimestamp).toISOString().slice(0, 10);
      if (age <= 30 * DAY && !seenDay.has(day)) { seenDay.add(day); continue; }
      if (deleted++ < 20) await m.delete().catch(() => {});
    }
  }
}
