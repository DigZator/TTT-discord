// Posts the rules, game rules, FAQ, alliance and jury text (times follow the schedule).
import { COLS } from '../../engine/index.js';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { NOPING, sleep } from '../util.js';

const CONTENT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'content');

function chunkText(text, max = 1900) {
  const out = []; let cur = '';
  for (const block of text.split(/\n\n/)) {
    if (cur && (cur + '\n\n' + block).length > max) { out.push(cur); cur = block; }
    else cur = cur ? `${cur}\n\n${block}` : block;
  }
  if (cur) out.push(cur);
  return out;
}

export class ContentMethods {
  async syncContent(keys = null) {
    const files = { rules: 'server-rules.md', gamerules: 'game-rules.md', faq: 'faq.md', alliance: 'alliance.md', jury: 'jury.md' };
    for (const [key, file] of Object.entries(files)) {
      if (keys && !keys.includes(key)) continue;
      const ch = await this.chan(key); if (!ch) continue;
      const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
      if (msgs) for (const m of msgs.filter((m) => m.author.id === this.client.user.id).values()) { await m.delete().catch(() => {}); await sleep(250); }
      const e = this.engine, vars = { window: e.windowText(), start: e.startText(), end: e.endText(), tally: e.tallyText(), map: e.mapText(), tz: e.tz, grid: `${e.gridSize()}×${e.gridSize()}`, size: String(e.gridSize()), lastcol: COLS[e.gridSize() - 1], minplayers: String(e.minPlayers) };
      const text = (await readFile(path.join(CONTENT_DIR, file), 'utf8')).replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m); // schedule times come from the editable schedule
      for (const part of chunkText(text)) { await ch.send({ content: part, allowedMentions: NOPING }); await sleep(350); }
    }
  }
}
