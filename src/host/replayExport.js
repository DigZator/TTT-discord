// Replay JSON delivery (Phase 2). The file itself is built and verified by the engine (replay/export.js); this layer only
// delivers it: a local copy of every finished game, and a post in a Host-only thread in #masterlogger.
// It runs automatically when a game ends and on demand from Game State → Replay JSON. A verification failure raises a Host alert and nothing is published.
import { AttachmentBuilder, ChannelType, ThreadAutoArchiveDuration } from 'discord.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { stringifyReplay } from '../replay/export.js';
import { NOPING } from '../discord/util.js';

export class ReplayExportMethods {
  async replayThread() {
    const s = this.s, ch = await s.chan('logger'); if (!ch) return null;
    let th = s.infra.replayThread ? await s.guild.channels.fetch(s.infra.replayThread).catch(() => null) : null;
    if (!th) {
      th = await ch.threads.create({ name: '🎞️ replays', type: ChannelType.PublicThread, autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek, reason: 'TTT replay files' });
      s.infra.replayThread = th.id; s.saveInfra();
    }
    if (th.archived) await th.setArchived(false).catch(() => {});
    return th;
  }

  /** Raises the alert: a ping to the Host role in #masterlogger and an error record. Nothing is published. */
  async replayAlert(reason, mismatches) {
    const s = this.s, role = s.hostRoleId, list = mismatches.slice(0, 6).map((m) => `• ${m}`).join('\n') + (mismatches.length > 6 ? `\n… and ${mismatches.length - 6} more` : '');
    const text = `${role ? `<@&${role}> ` : ''}🚨 **Replay export FAILED verification** (${reason}). The file rebuilt from the event history does not match the live game, so it was NOT published. The event log or the live state is wrong somewhere; check before archiving.\n${list}`;
    await s.post('logger', text, { allowedMentions: role ? { roles: [role] } : NOPING }).catch((e) => console.error('could not post the replay alert', e));
    s.error(new Error(`replay verification failed: ${mismatches[0] ?? 'unknown'}`), 'replay export');
  }

  /** Builds, verifies, saves and posts the replay. Returns { ok, name, size, complete } or { ok:false, error | mismatches }. Never throws. */
  async exportReplayFile(reason = 'manual') {
    if (this._replayBusy) return { ok: false, error: 'An export is already running.' };
    this._replayBusy = true;
    try {
      const r = await this.e.exportReplay();
      if (!r.ok) { await this.replayAlert(reason, r.mismatches); return { ok: false, mismatches: r.mismatches, error: `Verification failed: ${r.mismatches[0]}` }; }
      const complete = r.replay.header.complete, text = stringifyReplay(r.replay);
      let name = complete ? r.filename : r.filename.replace(/\.json$/, '-in-progress.json'), buf = Buffer.from(text), local = null;
      if (complete) { // the finished game is kept on the bot's disk too, next to the event logs
        try { const dir = path.join(this.s.store.eventDir ?? 'data', 'replays'); fs.mkdirSync(dir, { recursive: true }); local = path.join(dir, name); fs.writeFileSync(local, text); }
        catch (e) { this.s.error(e, 'replay local copy'); }
      }
      if (buf.length > 7.5e6) { buf = zlib.gzipSync(buf); name += '.gz'; } // Discord's attachment limit
      const th = await this.replayThread();
      if (!th) return { ok: false, error: '#masterlogger does not exist; run /setup-server' };
      const h = r.replay.header;
      await th.send({ content: `🎞️ **Replay** · ${reason} · ${complete ? `finished (${h.resultType})` : 'game in progress'} · ${h.events.count} events · ${r.replay.jury.length} jury round(s) · ${Math.ceil(buf.length / 1024)} KB · verified (${r.replay.final.checksum.slice(0, 19)}…)${r.warnings.length ? `\n⚠️ ${r.warnings.length} warning(s): ${r.warnings[0].slice(0, 200)}` : ''}`.slice(0, 2000),
        files: [new AttachmentBuilder(buf, { name })], allowedMentions: NOPING });
      this.s.logTag('REPLAY', `${reason}: ${name} (${Math.ceil(buf.length / 1024)} KB, ${h.events.count} events)${local ? ` · saved ${local}` : ''}`);
      return { ok: true, name, size: buf.length, complete, local, warnings: r.warnings };
    } catch (e) { this.s.error(e, 'replay export'); return { ok: false, error: e.message }; }
    finally { this._replayBusy = false; }
  }
}
