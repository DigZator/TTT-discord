// #victory-board: one persistent message with every player's cumulative points, edited in place.
import { EmbedBuilder } from 'discord.js';
import { NOPING } from '../util.js';
import { formatVictoryBoard } from './format.js';

export class VictoryMethods {
  /** The embed shared by the channel message and /victory-board. */
  async victoryEmbed() {
    const rows = await this.store.getScores(200);
    return new EmbedBuilder().setTitle('🏅 Victory Board').setColor(0xf1c40f)
      .setDescription(formatVictoryBoard(rows)).setFooter({ text: 'Cumulative points across all games' }).setTimestamp(new Date());
  }

  /** Repaints the channel message. Overlapping calls are coalesced into one follow-up run. */
  async updateVictoryBoard() {
    if (this._vbBusy) { this._vbAgain = true; return; }
    this._vbBusy = true;
    try {
      do {
        this._vbAgain = false;
        const ch = await this.chan('victory'); if (!ch) break;
        const payload = { content: '', embeds: [await this.victoryEmbed()], allowedMentions: NOPING };
        let msg = this.infra.victoryMsg ? await ch.messages.fetch(this.infra.victoryMsg).catch(() => null) : null;
        if (msg) await msg.edit(payload);
        else { msg = await ch.send(payload); this.infra.victoryMsg = msg.id; this.saveInfra(); }
      } while (this._vbAgain);
    } catch (e) { this.error(e, 'victory board'); }
    finally { this._vbBusy = false; }
  }
}
