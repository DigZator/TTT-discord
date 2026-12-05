// Host/admin edits of individual tanks.
import { COLS, THRESH, MAX_HEARTS, tile } from '../constants.js';

export const MAX_HOST_AP = 999; // typo guard for the Host edit path; AP has no game cap
import { ok, fail } from '../util.js';

export class AdminMethods {
  /** EN-23: the rules every tank must satisfy after any change. Returns a list of violations (empty = fine). */
  invariantErrors() {
    const errs = [], size = this.gridSize(), seen = new Map(), cap = THRESH[THRESH.length - 1];
    for (const p of this.players.values()) {
      const n = p.name ?? p.id;
      if (!Number.isInteger(p.ap) || p.ap < 0) errs.push(`${n}: AP is ${p.ap}`);
      if (!Number.isInteger(p.invested) || p.invested < 0 || p.invested > cap) errs.push(`${n}: range investment is ${p.invested}`);
      if (p.alive) {
        if (!Number.isInteger(p.hearts) || p.hearts < 1 || p.hearts > MAX_HEARTS) errs.push(`${n}: hearts are ${p.hearts}`);
        if (p.x != null || p.y != null) {
          if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x < 0 || p.y < 0 || p.x >= size || p.y >= size) errs.push(`${n}: position (${p.x},${p.y}) is off the ${size}x${size} grid`);
          else { const k = `${p.x},${p.y}`; if (seen.has(k)) errs.push(`${n} and ${seen.get(k)} share ${tile(p.x, p.y)}`); else seen.set(k, n); }
        }
      } else if (p.x != null || p.y != null || p.hearts !== 0 || p.ap !== 0 || p.invested !== 0) errs.push(`${n}: an eliminated tank still holds board or resource values`);
    }
    return errs;
  }

  async _adminEliminate(uid) { // must run inside the engine lock
    const p = this.players.get(uid);
    if (!p || !p.alive) return fail('That tank is not alive.');
    if (this.state.status !== 'active') return fail('The game is not active.');
    this._eliminate(p, this.living().length - 1, 'host');
    await this.announce(`💀 **${p.name} was eliminated by the host.**`);
    await this._checkSolo();
    return ok(`Eliminated **${p.name}**.`);
  }

  adminEliminate(uid) { return this.lock.run(() => this._adminEliminate(uid)); }

  adminRevive(uid, { hearts = 1, ap = 0 } = {}) {
    return this.lock.run(async () => {
      const p = this.players.get(uid), st = this.state;
      if (!p || p.alive) return fail('That tank is not eliminated.');
      if (st.status !== 'active') return fail('The game is not active.');
      const taken = new Set(this.living().map((o) => `${o.x},${o.y}`));
      const free = [];
      const size = this.gridSize();
      for (let x = 0; x < size; x++) for (let y = 0; y < size; y++) if (!taken.has(`${x},${y}`)) free.push([x, y]);
      [p.x, p.y] = free[Math.floor(Math.random() * free.length)];
      Object.assign(p, { alive: true, hearts, ap, invested: 0, active: false, placement: null, seq: null });
      this._save(p); this.hooks.jury?.();
      this._event('admin.revive', { uid, hearts, ap });
      await this.announce(`✨ **${p.name} has been revived.**`);
      return ok(`Revived **${p.name}** at ${tile(p.x, p.y)} with ${hearts} heart, ${ap} AP.`);
    });
  }

  /** HP-08 / EN-24: Host edit of hearts, AP, range investment or position. Obeys the engine invariants; hearts 0 is a real elimination. */
  adminSet(uid, field, raw) {
    return this.lock.run(async () => {
      const p = this.players.get(uid), f = String(field).toLowerCase().trim();
      if (!p) return fail('That slot has no player.');
      if (!p.alive) return fail('That tank is eliminated; revive it first.');
      const keep = { hearts: p.hearts, ap: p.ap, invested: p.invested, x: p.x, y: p.y };
      let before, after;
      if (['hearts', 'ap', 'invested'].includes(f)) {
        const s = String(raw).trim();
        if (!/^\d{1,4}$/.test(s)) return fail('Value must be a whole number (digits only).');
        const n = Number(s);
        if (f === 'hearts' && n === 0) { // goes through the real elimination path: AP and range are lost, jury, placement, announcement, win check
          const was = p.hearts, r = await this._adminEliminate(uid);
          return r.ok ? { ok: true, msg: `${p.name}: hearts ${was} → 0 (eliminated)`, before: was, after: 0, name: p.name, field: f } : r;
        }
        if (f === 'hearts' && n > MAX_HEARTS) return fail('Hearts must be 1–4 (0 eliminates the tank).');
        if (f === 'invested' && n > THRESH[THRESH.length - 1]) return fail('Range investment is capped at 20.');
        if (f === 'ap' && n > MAX_HOST_AP) return fail(`AP is capped at ${MAX_HOST_AP} for host edits.`);
        before = p[f]; p[f] = n; after = n;
      } else if (f === 'position' || f === 'pos') {
        if (p.x == null) return fail('Tanks have no position until the map opens.');
        const m = /^([A-Pa-p])\s*(\d{1,2})$/.exec(String(raw).trim());
        if (!m) return fail('Position must look like C7.');
        const size = this.gridSize(), x = COLS.indexOf(m[1].toUpperCase()), y = Number(m[2]) - 1;
        if (x < 0 || x >= size) return fail(`Column must be A–${COLS[size - 1]}.`);
        if (y < 0 || y >= size) return fail(`Row must be 1–${size}.`);
        if (this.living().some((o) => o !== p && o.x === x && o.y === y)) return fail('That tile is occupied.');
        before = tile(p.x, p.y); p.x = x; p.y = y; after = tile(x, y);
      } else return fail('Field must be hearts, ap, invested or position.');
      const bad = this.invariantErrors();
      if (bad.length) { Object.assign(p, keep); return fail(`That edit would break the rules (${bad[0]}); nothing was changed.`); }
      this._save(p);
      this._event('admin.set', { uid, field: f, before, after });
      return { ok: true, msg: `${p.name}: ${f} ${before} → ${after}`, before, after, name: p.name, field: f };
    });
  }
}
