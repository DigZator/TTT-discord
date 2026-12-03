// Archive and reset of a finished game.
import { AttachmentBuilder } from 'discord.js';
import { NOPING } from '../discord/util.js';

export class ArchiveMethods {
  // ---------- archive / reset ----------
  async archive(snap, reason, i) {
    const ch = await this.s.chan('results'); if (!ch) throw new Error('#game-results does not exist; run /setup-server');
    const rows = [...snap.players].sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99))
      .map((p) => `${p.placement ?? '—'}. ${p.name} — ${p.alive ? `alive (${p.hearts}❤ ${p.ap}AP)` : 'eliminated'}`).join('\n');
    await ch.send({
      content: `🗃️ **Game archive** · by ${i ? `<@${i.user.id}>` : 'the bot (auto)'} · <t:${Math.floor(Date.now() / 1000)}:F>\nStatus: ${snap.state.status} · day ${['active', 'ended'].includes(snap.state.status) ? snap.state.round : 0}\nReason: ${reason}\n\n${rows}`.slice(0, 2000),
      files: [new AttachmentBuilder(Buffer.from(JSON.stringify(snap, null, 2)), { name: `game-${snap.exportedAt.slice(0, 10)}.json` })],
      allowedMentions: NOPING,
    });
    this.e.record('archive.step', { step: 'summary', source: 'game-results', ok: true });
  }

  /** Saves the finished game to #game-results, and only if that succeeds, resets for the next game. */
  async archiveAndReset(reason, i) {
    await this.archive(this.e.snapshot(), reason, i);
    await this.resetGame();
  }

  async resetGame() {
    const s = this.s; s.infra.identity = null; s.infra.identityMap = false; s.infra.recap = false;
    const artIds = [...this.e.players.values()].map((p) => p.artMsgId).filter(Boolean);
    await this.e.newGame(); await s.art.clear(artIds); // display art is per game
    await s.setAllianceOpen(false); // the alliance forum is hidden again until the next map release
    for (const r of s.infra.rooms) if (r?.uid) await s.unassignRoom(r.n); // also deletes the dashboard threads
    await s.syncJury();
    s.ui.clear(); s.recent = []; s.boardForce = true; this.dirty = true;
  }
}
