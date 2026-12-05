// The persistent board-state message (the live battlefield) and its display modes:
//   Lobby / Scheduled  placeholder (no positions exist yet)
//   Briefing           banner with the first-window time
//   Active             during the operation window it updates after every action or every 10 min;
//                      outside the window ("idle") it refreshes every 6 h; killfeed events show for 1 minute
//   Paused             "Paused" banner
//   Ended              the final board
import { AttachmentBuilder } from 'discord.js';
import { renderBoard } from '../../render/board.js';
import { NOPING, unix } from '../util.js';

const BOARD_FALLBACK_WINDOW = 10 * 60e3;                                                                  // during the operation window
const BOARD_FALLBACK_IDLE = Math.min(6, Math.max(1, Number(process.env.BOARD_IDLE_HOURS || 6))) * 3600e3; // outside it: 6 h (configurable 1-6)
const EVENT_TTL = 60e3;                                                                                   // public events linger on the board for 1 minute

export class BoardMessageMethods {
  _boardEvents() { return this.recent.filter((x) => Date.now() - x.t < EVENT_TTL); }

  _sig() {
    const e = this.engine;
    return [this.boardTheme, e.state.status, e.state.paused, e.inWindow(), ...e.living().map((p) => `${p.id}:${p.x},${p.y}:${p.name}`).sort()].join('|');
  }

  async boardTick() {
    if (!this.infra?.channels?.board) return;
    const e = this.engine, now = Date.now();
    const inWindow = e.state.status === 'active' && !e.state.paused && e.inWindow();
    const sig = this._sig(), evKey = this._boardEvents().map((x) => x.t).join(',');
    const fallback = now - this.lastBoardAt >= (inWindow ? BOARD_FALLBACK_WINDOW : BOARD_FALLBACK_IDLE);
    const eventsChanged = evKey !== (this.lastEventsKey ?? ''); // a killfeed event appeared, or its minute on the board is over
    if (!this.boardForce && !fallback && !((this.boardDirty || eventsChanged) && (sig !== this.lastSig || eventsChanged))) return;
    this.boardDirty = false; this.boardForce = false; this.lastSig = sig; this.lastBoardAt = now; this.lastEventsKey = evKey;
    await this.updateBoard();
  }

  /** The banner line under the title, per lifecycle state. */
  boardBanner() {
    const e = this.engine, st = e.state, nt = e.nextEventTime(), rel = nt ? `<t:${unix(nt)}:R>` : '';
    if (st.status === 'lobby') return `*Lobby: ${e.players.size} player${e.players.size === 1 ? '' : 's'} joined. The game has not started.*`;
    if (st.status === 'scheduled') return `*Scheduled: the map and starting positions are revealed ${rel || `at ${e.mapText()}`}.*`;
    if (st.status === 'briefing') return `📋 **Briefing** — the map is open. The first operation window opens ${rel}.`;
    if (st.status === 'ended') return '🏁 **Final board** — the game has ended.';
    if (st.paused) return '⏸️ **PAUSED** — the host has paused the game. Nothing happens until it resumes.';
    return e.inWindow() ? `🟢 **Operation window open** until ${e.endStamp()} · Day ${e.day()}` : `🔴 Window closed · next event ${rel} · Day ${e.day()}`;
  }

  async updateBoard() {
    const ch = await this.chan('board'); if (!ch) return;
    const e = this.engine, st = e.state, living = e.living().filter((p) => p.x != null); // no positions before the map release
    const events = this._boardEvents().slice(-5).map((x) => `• ${x.text}`).join('\n');
    const hidden = st.status === 'lobby' || st.status === 'scheduled';
    const content = (`**⚔️ Battlefield** — updated <t:${Math.floor(Date.now() / 1000)}:R>\n${this.boardBanner()}` +
      (!hidden && living.length ? `\n\`\`\`\n${e.tankList()}\n\`\`\`` : '') +
      (events ? `\n**Recent events**\n${events}` : '')).slice(0, 2000);
    const payload = { content, files: [new AttachmentBuilder(renderBoard(living, { art: this.art.imgs(), grid: e.gridSize(), colors: this.colorMap(), theme: this.boardTheme }), { name: 'battlefield.png' })], allowedMentions: NOPING };
    let msg = this.infra.boardMsg ? await ch.messages.fetch(this.infra.boardMsg).catch(() => null) : null;
    if (msg) await msg.edit({ ...payload, attachments: [] });
    else { msg = await ch.send(payload); this.infra.boardMsg = msg.id; this.saveInfra(); }
  }
}
