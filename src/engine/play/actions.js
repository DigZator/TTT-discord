// Player actions inside the operation window: move, attack, upgrade range, heal, transfer, pass.
import { THRESH, MAX_HEARTS, HEAL_COST, tile, rangeOf, dist } from '../constants.js';
import { ok, fail } from '../util.js';

export class ActionMethods {
  // ---------- actions ----------
  async _tickThen() { await this._tick(); }

  // name/args describe the attempt for the event log; a failed attempt is logged as action.fail and changes nothing.
  _act(uid, fn, { window = true, name = 'action', args = {} } = {}) {
    const recv = this.now(); // when the command arrived, before it waits its turn for the lock
    return this.lock.run(async () => {
      await this._tick();
      return this._command(uid, { action: name, ...args }, recv, async () => {
        const res = await this._actInner(uid, fn, window);
        if (!res.ok && this.players.has(uid)) this._event('action.fail', { uid, action: name, args, reason: res.msg.replace(/^❌ /, '') });
        this._saveState(); this._flush(name);
        return res;
      });
    });
  }

  async _actInner(uid, fn, window) {
    if (this.state.status !== 'active') return fail(this._notActiveMsg());
    if (this.state.paused) return fail('The game is paused by the host.');
    const p = this.players.get(uid);
    if (!p) return fail('You are not in this game.');
    if (!p.alive) return fail('Your tank is eliminated. You can still /vote.');
    if (window && !this.inWindow()) return fail(`Outside the operation window (${this.windowText()}).`);
    return fn(p);
  }

  move(uid, dir, amount = 1) {
    return this._act(uid, (p) => {
      if (!Number.isInteger(amount) || amount < 1) return fail('Amount must be at least 1.');
      if (p.ap < amount) return fail(`Not enough AP (moving ${amount} costs ${amount}, you have ${p.ap}).`);
      const size = this.gridSize(), [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
      const occupied = new Set(this.living().filter((o) => o !== p).map((o) => `${o.x},${o.y}`));
      // The whole path is validated first, so a blocked route costs nothing and moves nothing.
      for (let s = 1; s <= amount; s++) {
        const nx = p.x + dx * s, ny = p.y + dy * s;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) return fail(`That path runs off the grid (you can move at most ${s - 1} that way).`);
        if (occupied.has(`${nx},${ny}`)) return fail(`Your path is blocked by a tank at ${tile(nx, ny)} (you can move at most ${s - 1} that way).`);
      }
      // The path is already validated, so every tile succeeds. Each tile is its own event (own seq and timestamp) carrying its AP and position change.
      p.active = true;
      for (let s = 1; s <= amount; s++) { p.ap -= 1; p.x += dx; p.y += dy; this._event('move.step', { uid, dir, step: s, of: amount }); }
      this._save(p);
      this._event('action.move', { uid, dir, amount });
      return ok(`🚜 Moved ${amount} tile${amount > 1 ? 's' : ''} ${dir} to **${tile(p.x, p.y)}**. AP left: ${p.ap}`);
    }, { name: 'move', args: { dir, amount } });
  }

  attack(uid, tid) {
    const raw = tid;
    return this._act(uid, async (p) => {
      tid = this._resolve(tid);
      const t = this.players.get(tid);
      if (tid === uid) return fail('A tank cannot attack itself.');
      if (!t || !t.alive) return fail('Target is not a living tank.');
      if (dist(p, t) > rangeOf(p)) return fail('Target is out of range.');
      if (p.ap < 1) return fail('Not enough AP.');
      p.ap -= 1; p.active = true; t.hearts -= 1;
      const st = this.state, rejected = st.peaceActive;
      this._event('action.attack', { uid, target: tid, eliminated: t.hearts <= 0 });
      if (rejected) {
        st.peaceActive = false;
        this._event('peace.reject', { by: uid });
        await this.announce('💥 **World Peace has been rejected.**');
        this.hooks.touchAll?.();
      }
      if (t.hearts <= 0) {
        this._eliminate(t, this.living().length - 1, 'attack', uid);
        this._save(p);
        this._log('kill', `${p.name} -> ${t.name}`);
        await this.announce(`💀 **${p.name} eliminated ${t.name}.**`, { board: true });
        await this._checkSolo();
      } else this._save(p, t);
      return ok(`💥 Attack landed on **${t.name}**. AP left: ${p.ap}`);
    }, { name: 'attack', args: { target: raw } });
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
      this._event('action.upgrade', { uid, amount });
      const next = THRESH.find((t) => t > p.invested);
      return ok(`🔭 Invested ${amount} AP (total ${p.invested}). Range: **${rangeOf(p)}**${rangeOf(p) > before ? ' ⬆️' : ''}. ` +
        (next ? `Next upgrade at ${next} total.` : 'Max range reached.') + ` AP left: ${p.ap}`);
    }, { name: 'upgrade', args: { amount } });
  }

  heal(uid) {
    return this._act(uid, (p) => {
      if (p.hearts >= MAX_HEARTS) return fail('You are already at 4 hearts.');
      if (p.ap < HEAL_COST) return fail(`Healing costs ${HEAL_COST} AP.`);
      p.ap -= HEAL_COST; p.hearts += 1; p.active = true; this._save(p);
      this._event('action.heal', { uid });
      return ok(`❤️ Healed. Hearts: ${p.hearts}. AP left: ${p.ap}`);
    }, { name: 'heal' });
  }

  transfer(uid, tid, amount) {
    const raw = tid;
    return this._act(uid, (p) => {
      tid = this._resolve(tid);
      const t = this.players.get(tid);
      if (tid === uid) return fail('You cannot transfer AP to yourself.');
      if (!t || !t.alive) return fail('Target is not a living tank.');
      if (amount < 1) return fail('Transfer at least 1 AP.');
      if (dist(p, t) > rangeOf(p)) return fail('Target is out of range.');
      if (p.ap < amount) return fail('Not enough AP.');
      p.ap -= amount; t.ap += amount; p.active = true; this._save(p, t);
      this._event('action.transfer', { uid, target: tid, amount });
      return ok(`📦 Sent ${amount} AP to **${t.name}**. AP left: ${p.ap}`);
    }, { name: 'transfer', args: { target: raw, amount } });
  }

  pass(uid) {
    return this._act(uid, (p) => { p.active = true; this._save(p); this._event('action.pass', { uid }); return ok('✅ Passed — you are registered as active.'); }, { name: 'pass' });
  }
}
