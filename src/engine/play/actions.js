// Player actions inside the operation window: move, attack, upgrade range, heal, transfer, pass.
import { GRID, THRESH, MAX_HEARTS, HEAL_COST, tile, rangeOf, dist } from '../constants.js';
import { ok, fail } from '../util.js';

export class ActionMethods {
  // ---------- actions ----------
  async _tickThen() { await this._tick(); }

  _act(uid, fn, { window = true } = {}) {
    return this.lock.run(async () => {
      await this._tick();
      if (this.state.status !== 'active') return fail(this._notActiveMsg());
      if (this.state.paused) return fail('The game is paused by the host.');
      const p = this.players.get(uid);
      if (!p) return fail('You are not in this game.');
      if (!p.alive) return fail('Your tank is eliminated. You can still /vote.');
      if (window && !this.inWindow()) return fail(`Outside the operation window (${this.windowText()}).`);
      const res = await fn(p);
      this._saveState();
      return res;
    });
  }

  move(uid, dir, amount = 1) {
    return this._act(uid, (p) => {
      if (!Number.isInteger(amount) || amount < 1) return fail('Amount must be at least 1.');
      if (p.ap < amount) return fail(`Not enough AP (moving ${amount} costs ${amount}, you have ${p.ap}).`);
      const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
      const occupied = new Set(this.living().filter((o) => o !== p).map((o) => `${o.x},${o.y}`));
      // The whole path is validated first, so a blocked route costs nothing and moves nothing.
      for (let s = 1; s <= amount; s++) {
        const nx = p.x + dx * s, ny = p.y + dy * s;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) return fail(`That path runs off the grid (you can move at most ${s - 1} that way).`);
        if (occupied.has(`${nx},${ny}`)) return fail(`Your path is blocked by a tank at ${tile(nx, ny)} (you can move at most ${s - 1} that way).`);
      }
      p.ap -= amount; p.active = true; p.x += dx * amount; p.y += dy * amount; this._save(p);
      return ok(`🚜 Moved ${amount} tile${amount > 1 ? 's' : ''} ${dir} to **${tile(p.x, p.y)}**. AP left: ${p.ap}`);
    });
  }

  attack(uid, tid) {
    return this._act(uid, async (p) => {
      tid = this._resolve(tid);
      const t = this.players.get(tid);
      if (tid === uid) return fail('A tank cannot attack itself.');
      if (!t || !t.alive) return fail('Target is not a living tank.');
      if (dist(p, t) > rangeOf(p)) return fail('Target is out of range.');
      if (p.ap < 1) return fail('Not enough AP.');
      p.ap -= 1; p.active = true; t.hearts -= 1;
      const st = this.state;
      if (st.peaceActive) {
        st.peaceActive = false;
        await this.announce('💥 **World Peace has been rejected.**');
        this.hooks.touchAll?.();
      }
      if (t.hearts <= 0) {
        this._eliminate(t, this.living().length - 1);
        this._save(p);
        this._log('kill', `${p.name} -> ${t.name}`);
        await this.announce(`💀 **${p.name} eliminated ${t.name}.**`, { board: true });
        await this._checkSolo();
      } else this._save(p, t);
      return ok(`💥 Attack landed on **${t.name}**. AP left: ${p.ap}`);
    });
  }

  upgrade(uid, amount) {
    return this._act(uid, (p) => {
      const cap = THRESH[THRESH.length - 1];
      if (p.invested >= cap) return fail('Your range is already at the maximum (7).');
      if (amount < 1) return fail('Invest at least 1 AP.');
      if (amount > cap - p.invested) return fail(`Only ${cap - p.invested} more AP can be invested in range.`);
      if (p.ap < amount) return fail('Not enough AP.');
      const before = rangeOf(p);
      p.ap -= amount; p.invested += amount; p.active = true; this._save(p);
      const next = THRESH.find((t) => t > p.invested);
      return ok(`🔭 Invested ${amount} AP (total ${p.invested}). Range: **${rangeOf(p)}**${rangeOf(p) > before ? ' ⬆️' : ''}. ` +
        (next ? `Next upgrade at ${next} total.` : 'Max range reached.') + ` AP left: ${p.ap}`);
    });
  }

  heal(uid) {
    return this._act(uid, (p) => {
      if (p.hearts >= MAX_HEARTS) return fail('You are already at 4 hearts.');
      if (p.ap < HEAL_COST) return fail(`Healing costs ${HEAL_COST} AP.`);
      p.ap -= HEAL_COST; p.hearts += 1; p.active = true; this._save(p);
      return ok(`❤️ Healed. Hearts: ${p.hearts}. AP left: ${p.ap}`);
    });
  }

  transfer(uid, tid, amount) {
    return this._act(uid, (p) => {
      tid = this._resolve(tid);
      const t = this.players.get(tid);
      if (tid === uid) return fail('You cannot transfer AP to yourself.');
      if (!t || !t.alive) return fail('Target is not a living tank.');
      if (amount < 1) return fail('Transfer at least 1 AP.');
      if (dist(p, t) > rangeOf(p)) return fail('Target is out of range.');
      if (p.ap < amount) return fail('Not enough AP.');
      p.ap -= amount; t.ap += amount; p.active = true; this._save(p, t);
      return ok(`📦 Sent ${amount} AP to **${t.name}**. AP left: ${p.ap}`);
    });
  }

  pass(uid) {
    return this._act(uid, (p) => { p.active = true; this._save(p); return ok('✅ Passed — you are registered as active.'); });
  }
}
