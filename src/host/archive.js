// Archive and reset of a finished game.
import { AttachmentBuilder, PermissionFlagsBits } from 'discord.js';
import { NOPING } from '../discord/util.js';
import { ArchiveRunner, newJob } from '../archive/job.js';
import { makeArchiveIo, ensureArchiveChannel, gameNo, gameTag } from '../discord/archiveIo.js';
import { stringifyReplay } from '../replay/export.js';

export class ArchiveMethods {
  // ---------- the archive pipeline (see src/archive/job.js) ----------
  get archiveJob() { return this._job ?? null; }
  persistJob(job) { this._job = job; this.s.store.saveArchiveJob?.(job); this.dirty = true; }

  _runner(job) {
    const tz = this.e.tz, exclude = new Set([...this.e.players.values()].map((p) => p.artMsgId).filter(Boolean));
    const io = makeArchiveIo(this.s, { tz, summary: (j) => this.postArchiveSummary(j) });
    io.reset = async () => { await this.resetGame(); await this.s.setup(null, { boot: true }); }; // state back to the lobby, then the deleted channels are rebuilt
    return new ArchiveRunner({ job, io, exclude, render: { names: io.names, tz }, persist: (j) => this.persistJob(j),
      onStep: (x) => this.e.record('archive.step', { step: x.step, source: x.source ?? null, ok: x.ok, ...(x.detail ? { detail: String(x.detail).slice(0, 300) } : {}) }) });
  }

  /** Starts the pipeline for an ended game. Runs in the background; progress is in the panel and survives a restart. */
  async startArchive(reason, i) {
    if (this.e.state.status !== 'ended') return { ok: false, msg: 'Only an ended game can be archived. End the game first (or wait for it to finish).' };
    if (this._job && !['done', 'cancelled'].includes(this._job.status)) return { ok: false, msg: 'An archive is already in progress. Resume or cancel it from the panel.' };
    const tag = gameTag(gameNo(this.s.infra)); let ach; // CF-13: one host-only channel per game, e.g. #game-001-archive
    try { ach = await ensureArchiveChannel(this.s, tag); } catch (err) { return { ok: false, msg: `❌ Could not create the archive channel: ${err.message}` }; }
    const job = newJob({ id: `arch-${Date.now()}`, game: tag, startedAt: new Date().toISOString(), by: i?.user?.id ?? null, reason });
    job.archiveChannel = ach.id; job.date = this.e.now().toFormat('yyyy-LL-dd');
    this.persistJob(job); this.runArchive();
    return { ok: true, msg: `🗃️ Archive started. Channels are locked read-only while the transcripts are copied to #${tag}-archive (host only). Nothing is deleted until you review the archive and confirm; progress is shown on the panel.` };
  }

  runArchive() {
    const job = this._job; if (!job || this._archiveRunning) return;
    this._archiveRunning = true;
    this._runner(job).run().then(async (j) => {
      await this.refresh().catch(() => {});
      if (j.status === 'failed') await this.s.logHost?.(`⚠️ Archive stopped in **${j.error.phase}**${j.error.source ? ` (${j.error.source})` : ''}: ${j.error.message}\nNothing was deleted unless the phase is clear. Use Resume on the panel after fixing the cause.`);
      else if (j.status === 'waiting') await this.s.logHost?.('🗃️ Archive copied and verified. Review the threads in the archive channel (#game-NNN-archive), then press **Delete originals + reset** on the panel.');
      else if (j.status === 'done') await this.s.logHost?.('🗃️ Archive finished: originals deleted, server reset for the next game.');
    }).catch((e) => this.s.error(e, 'archive')).finally(() => { this._archiveRunning = false; this.dirty = true; });
  }

  async loadArchiveJob() { this._job = (await this.s.store.readArchiveJob?.()) ?? null; if (this._job?.status === 'running') this.runArchive(); }
  resumeArchive() { if (!this._job || !['failed', 'waiting', 'running'].includes(this._job.status)) return { ok: false, msg: 'There is no archive to resume.' }; this.runArchive(); return { ok: true, msg: '▶️ Archive resumed.' }; }
  async cancelArchive() { if (!this._job) return { ok: false, msg: 'There is no archive.' }; return this._runner(this._job).cancel(); }
  confirmArchive() { if (!this._job) return { ok: false, msg: 'There is no archive.' }; const r = this._runner(this._job).confirmClear(); if (r.ok) this.runArchive(); return r.ok ? { ok: true, msg: '🗑️ Confirmed. Deleting the originals and resetting the server.' } : r; }

  // ---------- AR-13: opening an archive channel later (a deliberate Host action) ----------
  /** The per-game archive channels (`game-NNN-archive`) in the ARCHIVE category, oldest first, each with its current access. */
  async archiveChannels() {
    const results = await this.s.chan('results'); if (!results) return [];
    const all = await this.s.guild.channels.fetch(), spec = this.s.infra.roles?.spectator;
    return [...all.values()].filter((c) => c && c.parentId === results.parentId && /^game-\d{3,}-archive$/.test(c.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
      .map((c) => ({ id: c.id, name: c.name, open: !!(spec && c.permissionOverwrites?.cache?.get(spec)?.allow?.has(PermissionFlagsBits.ViewChannel)) }));
  }

  /** Opens an archive channel read-only to Tank, Jury and Spectator, or makes it host-only again. Only per-game archive channels qualify. */
  async setArchiveAccess(channelId, open) {
    const list = await this.archiveChannels(), c = list.find((x) => x.id === channelId);
    if (!c) return { ok: false, msg: 'That is not one of the game archive channels (or it no longer exists).' };
    if (c.open === !!open) return { ok: false, msg: `#${c.name} is already ${open ? 'open to everyone (read-only)' : 'host only'}.` };
    const ch = await this.s.guild.channels.fetch(channelId).catch(() => null); if (!ch) return { ok: false, msg: 'The channel could not be fetched.' };
    const ow = this.s.buildOW();
    try { await ch.permissionOverwrites.set(open ? ow.readOnly : ow.hidden, `TTT: archive ${open ? 'opened' : 'closed'} by the Host`); } catch (err) { return { ok: false, msg: `Discord refused the change: ${err.message}` }; }
    this.e.record('archive.step', { step: open ? 'access-open' : 'access-host-only', source: c.name, ok: true });
    return { ok: true, name: c.name, open: !!open, msg: open
      ? `🔓 #${c.name} is now readable by every Tank, Jury and Spectator (read-only). This exposes every thread in it, including the Masterlogger transcript and the jury votes.`
      : `🔒 #${c.name} is host only again.` };
  }

  /** Panel field: where the archive stands. */
  archiveLine() {
    const j = this._job; if (!j || j.status === 'cancelled') return null;
    const done = j.sources.filter((s) => s.copyDone || s.skip).length, tot = j.sources.length, msgs = j.sources.reduce((n, s) => n + s.copied, 0);
    const where = { lock: 'locking', plan: 'planning', copy: `copying ${done}/${tot} sources, ${msgs} messages`, summary: 'writing the summary', verify: 'verifying', 'await-clear': 'verified, waiting for you', clear: 'deleting originals', reset: 'resetting', done: 'finished' }[j.phase];
    return `${j.status === 'failed' ? `⚠️ stopped in ${j.error.phase}: ${j.error.message}` : j.status === 'waiting' ? '✅ verified; originals still in place' : j.status === 'done' ? '✅ finished' : `⏳ ${where}`}`.slice(0, 1000);
  }

  /** The summary thread: results, the final snapshot, the replay and the full event log. */
  async postArchiveSummary(job) {
    const res = await this.s.chan('results'); if (!res) throw new Error('#game-results does not exist; run /setup-server');
    const ch = (job.archiveChannel && (await this.s.client.channels.fetch(job.archiveChannel).catch(() => null))) || res;
    const snap = this.e.snapshot(), day = ['active', 'ended'].includes(snap.state.status) ? snap.state.round : 0;
    const rows = [...snap.players].sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99)).map((p) => `${p.placement ?? '—'}. ${p.name} — ${p.alive ? `alive (${p.hearts}❤ ${p.ap}AP)` : 'eliminated'}`).join('\n');
    const th = await ch.threads.create({ name: `${job.game} · SUMMARY`, type: 11, reason: 'TTT archive' });
    const files = [new AttachmentBuilder(Buffer.from(JSON.stringify(snap, null, 2)), { name: `${job.game}.json` })];
    let replayNote = '';
    try { const r = await this.e.exportReplay(); if (r.ok) files.push(new AttachmentBuilder(Buffer.from(stringifyReplay(r.replay)), { name: r.filename })); else replayNote = `\n⚠️ The replay failed verification (${r.mismatches?.[0] ?? 'unknown'}); the event log below is complete.`; } catch (e) { replayNote = `\n⚠️ The replay could not be built: ${e.message}`; }
    const log = Buffer.from(this.e.events.map((x) => JSON.stringify(x)).join('\n'));
    if (log.length < 7.5e6) files.push(new AttachmentBuilder(log, { name: `events-${job.game}.jsonl` })); else replayNote += '\n⚠️ The event log is too large to attach; it is in the bot\'s data folder.';
    await th.send({ content: `🗃️ **Game archive** · by ${job.by ? `<@${job.by}>` : 'the bot'} · ${job.game}\nStatus: ${snap.state.status} · day ${day}\nReason: ${job.reason}\n\n${rows.slice(0, 1200)}${replayNote}\n\n**Transcripts** (one thread per source, all in this channel):\n${job.sources.map((x) => `• ${x.label}${x.skip ? ` — not copied: ${x.skip}` : ` — ${x.copied} messages`}`).join('\n').slice(0, 500)}`.slice(0, 2000), files, allowedMentions: NOPING });
    // CF-13 / AR-05: the individual game result is also posted in the public #game-results (placements only; the archive itself stays host only).
    await res.send({ content: `🏁 **${job.game} · result** (${job.date ?? ''})\n${rows}\n\n-# The full archive is kept in a host-only channel.`.slice(0, 2000), allowedMentions: NOPING });
    return th.id;
  }

  /** Reset without archiving. The final snapshot, replay and event log are saved to #game-results first; if that fails the reset does not happen. */
  async emergencyReset(reason, i) {
    const tag = gameTag(gameNo(this.s.infra)); let ch; // the raw snapshot holds hidden values, so it goes to the host-only archive channel, not the public #game-results
    try { ch = await ensureArchiveChannel(this.s, tag); } catch (err) { throw new Error(`${err.message}; nothing was reset`); }
    const snap = this.e.snapshot(), log = Buffer.from(this.e.events.map((x) => JSON.stringify(x)).join('\n'));
    const files = [new AttachmentBuilder(Buffer.from(JSON.stringify(snap, null, 2)), { name: `${tag}-emergency-${snap.exportedAt.slice(0, 10)}.json` })];
    if (log.length < 7.5e6) files.push(new AttachmentBuilder(log, { name: `${tag}-emergency-events-${snap.exportedAt.slice(0, 10)}.jsonl` }));
    await ch.send({ content: `🔄 **Reset without archive** · by ${i ? `<@${i.user.id}>` : 'the bot'} · reason: ${reason}\nThe state and event log are saved here. Channel transcripts were NOT archived.`, files, allowedMentions: NOPING });
    this.e.record('archive.step', { step: 'emergency-snapshot', source: `${tag}-archive`, ok: true });
    await this.resetGame();
  }

  async resetGame() {
    const s = this.s; s.infra.identity = null; s.infra.identityMap = false; s.infra.recap = false;
    const artIds = [...this.e.players.values()].map((p) => p.artMsgId).filter(Boolean);
    const played = this.e.state.status !== 'lobby'; // AR-16: the game counter moves on once per played game (a repeated reset after a crash does not count twice)
    await this.e.newGame(); await s.art.clear(artIds);
    if (played) { s.infra.gameNo = gameNo(s.infra) + 1; s.saveInfra(); } // display art is per game
    await s.setAllianceOpen(false); // the alliance forum is hidden again until the next map release
    for (const r of s.infra.rooms) if (r?.uid) await s.unassignRoom(r.n); // also deletes the dashboard threads
    await s.syncJury();
    s.ui.clear(); s.recent = []; s.boardForce = true; this.dirty = true;
  }
}
