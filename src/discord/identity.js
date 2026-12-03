// The killfeed identity message: which account controls which tank (colour or art).
// Posted once at map release, then again after name/art/account changes. The killfeed is append-only, so changes are batched:
// the message goes out after QUIET ms without a further change (or MAX_WAIT ms after the first one). The pending state lives in
// infra, so a restart does not lose it. It is posted directly (not through announce), so it never lands in the board's "Recent events".
import { AttachmentBuilder } from 'discord.js';
import { renderLegend } from '../render/legend.js';

const QUIET = 3 * 60e3, MAX_WAIT = 10 * 60e3;

export class IdentityMethods {
  identityRows() {
    const out = [], colors = this.colorMap(), art = this.art.imgs();
    for (const rec of this.infra.rooms) { const p = rec?.uid ? this.engine.players.get(rec.uid) : null; if (p) out.push({ id: p.id, name: p.name, username: p.username, color: colors.get(p.id), img: art.get(p.id) ?? null, alive: p.alive }); }
    return out.filter((r) => r.color);
  }

  async postIdentity(reason = 'map', changed = []) {
    const rows = this.identityRows(); if (!rows.length) return;
    const names = changed.map((id) => this.engine.players.get(id)?.name).filter(Boolean);
    const head = reason === 'map' ? '🪪 **Tank identities** — who controls which tank.'
      : `🪪 **Tank identities updated**${names.length ? ` (${names.join(', ')})` : ''}.`;
    const lines = rows.map((r) => `• **${r.name}** · ${r.color.name}${r.img ? ' (art)' : ''} · @${r.username ?? '?'}${r.alive ? '' : ' · out'}`);
    const files = [new AttachmentBuilder(renderLegend(rows, { theme: this.boardTheme }), { name: 'tanks.png' })];
    await this.post('killfeed', `${head}\n${lines.join('\n')}`.slice(0, 2000), { files });
  }

  /** Called whenever a name, art or account changes. Nothing is posted before the map is released. */
  identityChanged(uid) {
    if (!this.released || !this.infra) return;
    const now = Date.now(), id = (this.infra.identity ??= { first: now, last: now, uids: [] });
    id.last = now; if (uid && !id.uids.includes(uid)) id.uids.push(uid);
    this.saveInfra();
  }

  async identityWorker() {
    const id = this.infra?.identity; if (!id || !this.released || !this.ready) return;
    const now = Date.now(); if (now - id.last < QUIET && now - id.first < MAX_WAIT) return;
    this.infra.identity = null; this.saveInfra();
    try { await this.postIdentity('changed', id.uids); }
    catch (e) { this.infra.identity ??= { first: id.first, last: Date.now(), uids: id.uids }; this.saveInfra(); throw e; }
  }
}
