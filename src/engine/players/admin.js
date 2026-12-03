// Host/admin edits of individual tanks.
import { COLS, THRESH, MAX_HEARTS, tile } from '../constants.js';
import { ok, fail } from '../util.js';

export class AdminMethods {
  adminEliminate(uid) {
    return this.lock.run(async () => {
      const p = this.players.get(uid);
      if (!p || !p.alive) return fail('That tank is not alive.');
      if (this.state.status !== 'active') return fail('The game is not active.');
      this._eliminate(p, this.living().length - 1, 'host');
      await this.announce(`💀 **${p.name} was eliminated by the host.**`);
      await this._checkSolo();
      return ok(`Eliminated **${p.name}**.`);
    });
  }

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

  adminSet(uid, field, raw) {
    return this.lock.run(async () => {
      const p = this.players.get(uid), f = String(field).toLowerCase().trim();
      if (!p) return fail('That slot has no player.');
      if (!p.alive) return fail('That tank is eliminated; revive it first.');
      let before, after;
      if (['hearts', 'ap', 'invested'].includes(f)) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) return fail('Value must be a whole number.');
        if (f === 'hearts' && (n < 1 || n > MAX_HEARTS)) return fail('Hearts must be 1–4 (use Eliminate to remove a tank).');
        if (f === 'invested' && n > THRESH[THRESH.length - 1]) return fail('Range investment is capped at 20.');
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
      this._save(p);
      this._event('admin.set', { uid, field: f, before, after });
      return { ok: true, msg: `${p.name}: ${f} ${before} → ${after}`, before, after, name: p.name, field: f };
    });
  }

  flagPlayer(uid, reason) {
    return this.lock.run(async () => {
      const p = this.players.get(uid);
      if (!p) return fail('That slot has no player.');
      this.state.flags ??= {};
      if (reason) this.state.flags[uid] = reason; else delete this.state.flags[uid];
      this._saveState(); this._event('admin.flag', { uid, reason: reason || null });
      return ok(reason ? `🚩 Flagged **${p.name}**: ${reason}` : `Cleared the flag on **${p.name}**.`);
    });
  }
}
