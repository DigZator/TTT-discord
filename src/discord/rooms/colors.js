// Tank colours by player slot (room number) and board themes. Nothing is reshuffled when players leave.
import { colorForSlot } from '../../engine/colors.js';
import { THEMES, themeName } from '../../render/board.js';

export class ColorMethods {
  /** { name, hex } of a player's tank, or null if the player has no room. */
  colorOf(uid) { const r = this.roomOf(uid); return r ? colorForSlot(r.n) : null; }

  /** uid -> colour for every assigned room (passed to the renderer). */
  colorMap() { const m = new Map(); for (const r of this.infra?.rooms ?? []) if (r?.uid) m.set(r.uid, colorForSlot(r.n)); return m; }

  /** The public board's theme (host setting, default navy). */
  get boardTheme() { return themeName(this.infra?.boardTheme); }

  /** A player's own theme for their private renders (their choice, else the host's). */
  themeFor(uid) { const t = this.roomOf(uid)?.theme; return THEMES[t] ? t : this.boardTheme; }
}
